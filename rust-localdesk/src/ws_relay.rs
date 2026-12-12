use axum::{
    extract::ws::{Message, WebSocket, WebSocketUpgrade},
    extract::{ConnectInfo, State},
    response::IntoResponse,
};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    net::{IpAddr, SocketAddr},
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};
use tokio::sync::{mpsc, RwLock};

use crate::const_time_eq;

const WS_JOIN_WINDOW_MS: u128 = 60_000;
const WS_JOIN_MAX_ATTEMPTS: usize = 15;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerMetadata {
    pub peer_id: String,
    pub role: String,
    pub device_name: String,
    pub platform: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub battery_level: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_charging: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub public_key_jwk: Option<Value>,
}

#[derive(Clone)]
pub struct ConnectedClient {
    pub meta: PeerMetadata,
    pub tx: mpsc::UnboundedSender<Message>,
    pub joined_at_ms: u128,
}

pub type RoomsMap = Arc<RwLock<HashMap<String, HashMap<String, ConnectedClient>>>>;
pub type RoomAuthMap = Arc<RwLock<HashMap<String, String>>>;
pub type RateLimitMap = Arc<RwLock<HashMap<IpAddr, Vec<u128>>>>;

#[derive(Clone)]
pub struct RelayState {
    pub rooms: RoomsMap,
    pub room_auth: RoomAuthMap,
    pub join_attempts: RateLimitMap,
}

pub fn new_relay_state() -> RelayState {
    RelayState {
        rooms: Arc::new(RwLock::new(HashMap::new())),
        room_auth: Arc::new(RwLock::new(HashMap::new())),
        join_attempts: Arc::new(RwLock::new(HashMap::new())),
    }
}

fn now_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

pub async fn ws_handler(
    ws: WebSocketUpgrade,
    ConnectInfo(remote_addr): ConnectInfo<SocketAddr>,
    State(relay): State<RelayState>,
) -> impl IntoResponse {
    let client_ip = remote_addr.ip();
    ws.on_upgrade(move |socket| handle_socket(socket, relay, client_ip))
}

async fn handle_socket(socket: WebSocket, relay: RelayState, client_ip: IpAddr) {
    let (mut ws_tx, mut ws_rx) = socket.split();
    let (tx, mut rx) = mpsc::unbounded_channel::<Message>();

    let writer = tokio::spawn(async move {
        while let Some(msg) = rx.recv().await {
            if ws_tx.send(msg).await.is_err() {
                break;
            }
        }
    });

    let mut active_room: Option<String> = None;
    let mut active_peer_id: Option<String> = None;

    while let Some(Ok(frame)) = ws_rx.next().await {
        let Message::Text(raw) = frame else {
            continue;
        };
        let Ok(msg) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        let msg_type = msg.get("type").and_then(|v| v.as_str()).unwrap_or("");

        match msg_type {
            "ping" => {
                let pong = json!({
                    "type": "pong",
                    "clientTime": msg.get("clientTime").cloned().unwrap_or(Value::Null),
                    "serverTime": now_ms() as u64,
                });
                let _ = tx.send(Message::Text(pong.to_string()));
            }
            "room:join" => {
                let now = now_ms();
                {
                    let mut rl = relay.join_attempts.write().await;
                    let attempts = rl.entry(client_ip).or_default();
                    attempts.retain(|&ts| now.saturating_sub(ts) < WS_JOIN_WINDOW_MS);
                    if attempts.len() >= WS_JOIN_MAX_ATTEMPTS {
                        let _ = tx.send(Message::Text(
                            json!({
                                "type": "room:rate_limited",
                                "message": "Too many pairing attempts. Please wait a minute and try again."
                            })
                            .to_string(),
                        ));
                        continue;
                    }
                    attempts.push(now);
                }

                let room_code = msg
                    .get("roomCode")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_uppercase()
                    .chars()
                    .take(16)
                    .collect::<String>();

                let auth_proof = msg
                    .get("authProof")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_lowercase();

                let meta_res = msg
                    .get("meta")
                    .cloned()
                    .map(serde_json::from_value::<PeerMetadata>);

                let Some(Ok(meta)) = meta_res else {
                    let _ = tx.send(Message::Text(
                        json!({ "type": "error", "message": "Invalid room join payload" })
                            .to_string(),
                    ));
                    continue;
                };

                if room_code.is_empty() || meta.peer_id.is_empty() || meta.role.is_empty() {
                    let _ = tx.send(Message::Text(
                        json!({ "type": "error", "message": "Invalid room join payload" })
                            .to_string(),
                    ));
                    continue;
                }

                if auth_proof.len() != 64 || !auth_proof.chars().all(|c| c.is_ascii_hexdigit()) {
                    let _ = tx.send(Message::Text(
                        json!({
                            "type": "room:unauthorized",
                            "roomCode": room_code,
                            "message": "Missing or invalid pairing passkey proof."
                        })
                        .to_string(),
                    ));
                    continue;
                }

                if let (Some(prev_room), Some(prev_peer)) =
                    (active_room.take(), active_peer_id.take())
                {
                    leave_room(&relay, &prev_room, &prev_peer).await;
                }

                let mut guard = relay.rooms.write().await;
                let mut auth_guard = relay.room_auth.write().await;
                let room = guard.entry(room_code.clone()).or_default();

                if room.is_empty() {
                    auth_guard.insert(room_code.clone(), auth_proof);
                } else {
                    let expected = auth_guard.get(&room_code).map(String::as_str).unwrap_or("");
                    if !const_time_eq(&auth_proof, expected) {
                        let _ = tx.send(Message::Text(
                            json!({
                                "type": "room:unauthorized",
                                "roomCode": room_code,
                                "message": "Pairing passkey mismatch. Re-scan QR or enter matching passkey."
                            })
                            .to_string(),
                        ));
                        continue;
                    }
                }

                if !room.contains_key(&meta.peer_id) && room.len() >= 2 {
                    let _ = tx.send(Message::Text(
                        json!({
                            "type": "room:full",
                            "roomCode": room_code,
                            "message": "This pairing code is already in use by two connected devices."
                        })
                        .to_string(),
                    ));
                    continue;
                }

                room.insert(
                    meta.peer_id.clone(),
                    ConnectedClient {
                        meta: meta.clone(),
                        tx: tx.clone(),
                        joined_at_ms: now_ms(),
                    },
                );

                let peers: Vec<PeerMetadata> = room.values().map(|c| c.meta.clone()).collect();
                let _ = tx.send(Message::Text(
                    json!({
                        "type": "room:state",
                        "roomCode": room_code,
                        "peers": peers
                    })
                    .to_string(),
                ));

                let joined_payload = json!({
                    "type": "peer:joined",
                    "peer": meta,
                    "peers": peers
                })
                .to_string();
                for (pid, client) in room.iter() {
                    if pid != &meta.peer_id {
                        let _ = client.tx.send(Message::Text(joined_payload.clone()));
                    }
                }

                active_room = Some(room_code);
                active_peer_id = Some(meta.peer_id);
            }
            "room:leave" => {
                if let (Some(room_code), Some(peer_id)) =
                    (active_room.take(), active_peer_id.take())
                {
                    leave_room(&relay, &room_code, &peer_id).await;
                }
            }
            "peer:update_meta" => {
                let (Some(room_code), Some(peer_id)) = (&active_room, &active_peer_id) else {
                    continue;
                };
                let mut guard = relay.rooms.write().await;
                let Some(room) = guard.get_mut(room_code) else {
                    continue;
                };
                if let Some(patch) = msg.get("meta") {
                    if let Some(client) = room.get_mut(peer_id) {
                        if let Some(name) = patch.get("deviceName").and_then(|v| v.as_str()) {
                            client.meta.device_name = name.to_string();
                        }
                        if let Some(bat) = patch.get("batteryLevel").and_then(|v| v.as_f64()) {
                            client.meta.battery_level = Some(bat.clamp(0.0, 100.0));
                        }
                        if let Some(jwk) = patch.get("publicKeyJwk") {
                            client.meta.public_key_jwk = Some(jwk.clone());
                        }
                    }
                }
                let updated_meta = room.get(peer_id).map(|c| c.meta.clone());
                let peers: Vec<PeerMetadata> = room.values().map(|c| c.meta.clone()).collect();
                let payload = json!({
                    "type": "peer:updated",
                    "peer": updated_meta,
                    "peers": peers
                })
                .to_string();
                for (pid, client) in room.iter() {
                    if pid != peer_id {
                        let _ = client.tx.send(Message::Text(payload.clone()));
                    }
                }
            }
            "crypto:pubkey" | "webrtc:offer" | "webrtc:answer" | "webrtc:ice"
            | "e2ee:envelope" | "e2ee:ack" => {
                let (Some(room_code), Some(peer_id)) = (&active_room, &active_peer_id) else {
                    continue;
                };
                let guard = relay.rooms.read().await;
                let Some(room) = guard.get(room_code) else {
                    continue;
                };
                let mut outbound = msg.clone();
                if let Some(obj) = outbound.as_object_mut() {
                    obj.insert("fromPeerId".to_string(), Value::String(peer_id.clone()));
                }
                let text = outbound.to_string();
                let target_peer_id = msg.get("targetPeerId").and_then(|v| v.as_str());
                if let Some(target) = target_peer_id.and_then(|id| room.get(id)) {
                    let _ = target.tx.send(Message::Text(text));
                } else {
                    for (pid, client) in room.iter() {
                        if pid != peer_id {
                            let _ = client.tx.send(Message::Text(text.clone()));
                        }
                    }
                }
            }
            _ => {}
        }
    }

    if let (Some(room_code), Some(peer_id)) = (active_room.take(), active_peer_id.take()) {
        leave_room(&relay, &room_code, &peer_id).await;
    }

    writer.abort();
}

async fn leave_room(relay: &RelayState, room_code: &str, peer_id: &str) {
    let mut guard = relay.rooms.write().await;
    let should_remove = if let Some(room) = guard.get_mut(room_code) {
        room.remove(peer_id);
        let peers: Vec<PeerMetadata> = room.values().map(|c| c.meta.clone()).collect();
        let left_msg = json!({
            "type": "peer:left",
            "peerId": peer_id,
            "peers": peers
        })
        .to_string();
        for client in room.values() {
            let _ = client.tx.send(Message::Text(left_msg.clone()));
        }
        room.is_empty()
    } else {
        false
    };
    if should_remove {
        guard.remove(room_code);
        relay.room_auth.write().await.remove(room_code);
    }
}
