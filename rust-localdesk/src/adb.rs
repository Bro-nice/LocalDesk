use axum::{
    body::Bytes,
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        Query, State,
    },
    http::{header, HeaderMap, StatusCode},
    response::IntoResponse,
    Json,
};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    process::Stdio,
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::{Child, Command},
    sync::{mpsc, RwLock},
    time::{sleep, timeout},
};

use crate::{const_time_eq, extract_bearer_token, ControlToken};

const MAX_MJPEG_BUF: usize = 8 * 1024 * 1024;

#[derive(Clone)]
pub struct NativeAndroidClient {
    pub serial: String,
    pub code: String,
    pub auth_hash: String,
    pub model: String,
    pub width: u32,
    pub height: u32,
    pub ctrl_tx: mpsc::UnboundedSender<Vec<u8>>,
    pub viewer_tx: Arc<RwLock<Option<mpsc::Sender<Vec<u8>>>>>,
}

pub type NativePhonesMap = Arc<RwLock<HashMap<String, NativeAndroidClient>>>;

pub fn new_native_phones_map() -> NativePhonesMap {
    Arc::new(RwLock::new(HashMap::new()))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdbDeviceInfo {
    pub serial: String,
    pub state: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MdnsServiceEntry {
    pub instance: String,
    pub service_type: String,
    pub host_port: String,
    pub ip: String,
    pub port: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdbFileEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
}

#[derive(Deserialize)]
pub struct PairBody {
    pub address: Option<String>,
    pub code: Option<String>,
}

#[derive(Deserialize)]
pub struct ConnectBody {
    pub address: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QrPairBody {
    pub qr_payload: Option<String>,
}

#[derive(Deserialize)]
pub struct LsQuery {
    pub serial: Option<String>,
    pub path: Option<String>,
}

#[derive(Deserialize)]
pub struct OpenSettingsBody {
    pub serial: Option<String>,
    pub target: Option<String>,
}

#[derive(Deserialize)]
pub struct StatusQuery {
    pub code: Option<String>,
    pub auth: Option<String>,
}

#[derive(Deserialize)]
pub struct WsAdbQuery {
    pub role: Option<String>,
    pub code: Option<String>,
    pub auth: Option<String>,
    pub model: Option<String>,
    pub w: Option<u32>,
    pub h: Option<u32>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopInputBody {
    pub action: Option<String>,
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub dx: Option<f64>,
    pub dy: Option<f64>,
    pub button: Option<String>,
    pub delta_y: Option<f64>,
    pub key: Option<String>,
    pub text: Option<String>,
}

#[derive(Deserialize)]
pub struct SmartViewLaunchBody {
    pub target: Option<String>,
    pub serial: Option<String>,
}

fn is_valid_host_port(s: &str) -> bool {
    (3..=64).contains(&s.len())
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':'))
}

fn is_valid_pair_code(s: &str) -> bool {
    (4..=8).contains(&s.len()) && s.chars().all(|c| c.is_ascii_digit())
}

pub fn is_valid_serial(s: &str) -> bool {
    (2..=64).contains(&s.len())
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ':' | '-'))
}

fn is_valid_adb_path(p: &str) -> bool {
    (p.starts_with("/sdcard") || p.starts_with("/storage/emulated/0"))
        && !p.contains("..")
        && p.chars().all(|c| {
            c.is_ascii_alphanumeric() || matches!(c, '/' | '.' | '_' | ' ' | '-' | '(' | ')')
        })
}

fn is_allowed_keycode(k: &str) -> bool {
    matches!(
        k,
        "KEYCODE_HOME"
            | "KEYCODE_BACK"
            | "KEYCODE_APP_SWITCH"
            | "KEYCODE_VOLUME_UP"
            | "KEYCODE_VOLUME_DOWN"
            | "KEYCODE_POWER"
            | "KEYCODE_DEL"
            | "KEYCODE_ENTER"
            | "KEYCODE_SPACE"
            | "KEYCODE_TAB"
            | "KEYCODE_ESCAPE"
            | "KEYCODE_DPAD_UP"
            | "KEYCODE_DPAD_DOWN"
            | "KEYCODE_DPAD_LEFT"
            | "KEYCODE_DPAD_RIGHT"
    )
}

pub async fn check_binary(cmd: &str, args: &[&str]) -> bool {
    timeout(
        Duration::from_millis(2000),
        Command::new(cmd).args(args).output(),
    )
    .await
    .map(|r| r.map(|o| o.status.success()).unwrap_or(false))
    .unwrap_or(false)
}

pub async fn exec_adb(args: &[&str], timeout_ms: u64) -> Result<String, String> {
    let out = timeout(
        Duration::from_millis(timeout_ms),
        Command::new("adb").args(args).output(),
    )
    .await
    .map_err(|_| "adb command timed out".to_string())?
    .map_err(|e| format!("failed to run adb: {e}"))?;

    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).to_string())
    } else {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        Err(if err.is_empty() {
            "adb command failed".to_string()
        } else {
            err
        })
    }
}

pub async fn list_adb_devices() -> Vec<AdbDeviceInfo> {
    let Ok(stdout) = exec_adb(&["devices", "-l"], 3000).await else {
        return Vec::new();
    };
    let mut devices = Vec::new();
    for raw_line in stdout.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with("List of devices") {
            continue;
        }
        let parts: Vec<&str> = line.split_whitespace().collect();
        let Some(&serial) = parts.first() else {
            continue;
        };
        if !is_valid_serial(serial) {
            continue;
        }
        let state = parts.get(1).copied().unwrap_or("unknown").to_string();
        let model = parts
            .iter()
            .find_map(|p| p.strip_prefix("model:"))
            .map(|m| m.replace('_', " "))
            .or_else(|| Some(serial.to_string()));

        let mut width = 1080u32;
        let mut height = 2400u32;
        if state == "device" {
            if let Ok(size_out) = exec_adb(&["-s", serial, "shell", "wm", "size"], 2000).await {
                if let Some((w, h)) = parse_wm_size(&size_out) {
                    width = w;
                    height = h;
                }
            }
        }
        devices.push(AdbDeviceInfo {
            serial: serial.to_string(),
            state,
            model,
            width: Some(width),
            height: Some(height),
        });
    }
    devices
}

fn parse_wm_size(stdout: &str) -> Option<(u32, u32)> {
    for tok in stdout.split_whitespace() {
        if let Some((a, b)) = tok.split_once('x') {
            if let (Ok(w), Ok(h)) = (a.parse::<u32>(), b.parse::<u32>()) {
                return Some((w, h));
            }
        }
    }
    None
}

pub fn parse_adb_qr_payload(qr_payload: &str) -> Option<(String, String)> {
    let raw = qr_payload.trim();
    if raw.len() < 5 || !raw[..5].eq_ignore_ascii_case("WIFI:") {
        return None;
    }
    let mut t_val = String::new();
    let mut s_val = String::new();
    let mut p_val = String::new();
    for part in raw[5..].split(';') {
        if let Some((k, v)) = part.split_once(':') {
            match k.trim().to_ascii_uppercase().as_str() {
                "T" => t_val = v.trim().to_string(),
                "S" => s_val = v.trim().to_string(),
                "P" => p_val = v.trim().to_string(),
                _ => {}
            }
        }
    }
    if !t_val.eq_ignore_ascii_case("ADB") {
        return None;
    }
    let service_ok = (2..=96).contains(&s_val.len())
        && s_val
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'));
    let pass_ok = (4..=32).contains(&p_val.len())
        && p_val.chars().all(|c| {
            c.is_ascii_alphanumeric() || matches!(c, '!' | '@' | '#' | '$' | '%' | '^' | '&' | '*' | '.' | '_' | '-')
        });
    if service_ok && pass_ok {
        Some((s_val, p_val))
    } else {
        None
    }
}

pub async fn list_mdns_services() -> Vec<MdnsServiceEntry> {
    let Ok(stdout) = exec_adb(&["mdns", "services"], 3000).await else {
        return Vec::new();
    };
    let mut entries = Vec::new();
    for raw_line in stdout.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with("List of") {
            continue;
        }
        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.len() < 3 {
            continue;
        }
        let host_port = parts[2];
        let Some((ip, port)) = host_port.rsplit_once(':') else {
            continue;
        };
        entries.push(MdnsServiceEntry {
            instance: parts[0].to_string(),
            service_type: parts[1].to_string(),
            host_port: host_port.to_string(),
            ip: ip.to_string(),
            port: port.to_string(),
        });
    }
    entries.sort_by_key(|e| if e.ip.parse::<std::net::Ipv4Addr>().is_ok() { 0 } else { 1 });
    entries
}

async fn wait_for_mdns<F>(pred: F, attempts: usize, delay_ms: u64) -> Option<MdnsServiceEntry>
where
    F: Fn(&MdnsServiceEntry) -> bool,
{
    for i in 0..attempts {
        let list = list_mdns_services().await;
        if let Some(hit) = list.into_iter().find(|e| pred(e)) {
            return Some(hit);
        }
        if i + 1 < attempts {
            sleep(Duration::from_millis(delay_ms)).await;
        }
    }
    None
}

pub async fn adb_status_handler(
    State(native_phones): State<NativePhonesMap>,
    State(control_token): State<ControlToken>,
    headers: HeaderMap,
    Query(q): Query<StatusQuery>,
) -> impl IntoResponse {
    let q_code = q.code.unwrap_or_default().trim().to_uppercase();
    let q_auth = q.auth.unwrap_or_default().trim().to_lowercase();
    let is_host_authorized =
        extract_bearer_token(&headers).is_some_and(|tok| const_time_eq(tok, &control_token));

    let available_bin = if is_host_authorized {
        check_binary("adb", &["version"]).await
    } else {
        false
    };
    let high_fps = if available_bin {
        check_binary("ffmpeg", &["-version"]).await
    } else {
        false
    };
    let mut devices = if available_bin {
        list_adb_devices().await
    } else {
        Vec::new()
    };

    let mut native_count = 0usize;
    if !q_code.is_empty() && q_auth.len() == 64 && q_auth.chars().all(|c| c.is_ascii_hexdigit()) {
        let guard = native_phones.read().await;
        for client in guard.values() {
            if client.code == q_code && const_time_eq(&client.auth_hash, &q_auth) {
                native_count += 1;
                devices.insert(
                    0,
                    AdbDeviceInfo {
                        serial: client.serial.clone(),
                        state: "device".to_string(),
                        model: Some(format!("{} (Native E2EE)", client.model)),
                        width: Some(client.width),
                        height: Some(client.height),
                    },
                );
            }
        }
    }

    let available = available_bin || native_count > 0;
    Json(json!({ "available": available, "highFps": high_fps, "devices": devices }))
}

pub async fn adb_pair_handler(Json(body): Json<PairBody>) -> impl IntoResponse {
    let address = body.address.unwrap_or_default().trim().to_string();
    let code = body.code.unwrap_or_default().trim().to_string();
    if !is_valid_host_port(&address) || !is_valid_pair_code(&code) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": "Invalid IP:port or pairing code format." })),
        );
    }
    match exec_adb(&["pair", &address, &code], 10000).await {
        Ok(out) => (StatusCode::OK, Json(json!({ "ok": true, "output": out.trim() }))),
        Err(err) => (StatusCode::BAD_REQUEST, Json(json!({ "ok": false, "error": err }))),
    }
}

pub async fn adb_connect_handler(Json(body): Json<ConnectBody>) -> impl IntoResponse {
    let address = body.address.unwrap_or_default().trim().to_string();
    if !is_valid_host_port(&address) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": "Invalid IP:port address." })),
        );
    }
    match exec_adb(&["connect", &address], 8000).await {
        Ok(out) => {
            let devices = list_adb_devices().await;
            (
                StatusCode::OK,
                Json(json!({ "ok": true, "output": out.trim(), "devices": devices })),
            )
        }
        Err(err) => (StatusCode::BAD_REQUEST, Json(json!({ "ok": false, "error": err }))),
    }
}

pub async fn adb_discover_handler() -> impl IntoResponse {
    let (services, devices) = tokio::join!(list_mdns_services(), list_adb_devices());
    let pairing: Vec<_> = services
        .iter()
        .filter(|s| s.service_type.contains("pairing"))
        .cloned()
        .collect();
    let connect: Vec<_> = services
        .into_iter()
        .filter(|s| s.service_type.contains("connect"))
        .collect();
    Json(json!({
        "ok": true,
        "pairingServices": pairing,
        "connectServices": connect,
        "devices": devices,
    }))
}

pub async fn adb_auto_connect_handler() -> impl IntoResponse {
    let mut devices = list_adb_devices().await;
    if let Some(ready) = devices.iter().find(|d| d.state == "device") {
        return Json(json!({ "ok": true, "connectedAddress": ready.serial, "devices": devices }));
    }
    let services = list_mdns_services().await;
    for svc in services
        .into_iter()
        .filter(|s| s.service_type.contains("connect"))
    {
        if exec_adb(&["connect", &svc.host_port], 6000).await.is_ok() {
            devices = list_adb_devices().await;
            if let Some(found) = devices.iter().find(|d| d.state == "device") {
                return Json(json!({
                    "ok": true,
                    "connectedAddress": found.serial,
                    "devices": devices,
                }));
            }
        }
    }
    Json(json!({
        "ok": false,
        "devices": devices,
        "error": "No paired phone detected yet. Scan your phone Wireless Debugging QR code once.",
    }))
}

pub async fn adb_qr_pair_handler(Json(body): Json<QrPairBody>) -> impl IntoResponse {
    let payload = body.qr_payload.unwrap_or_default();
    let Some((service, password)) = parse_adb_qr_payload(&payload) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": "Not a valid Android Wireless Debugging QR code." })),
        );
    };

    let pairing_svc = match wait_for_mdns(
        |s| s.service_type.contains("pairing") && s.instance == service,
        6,
        400,
    )
    .await
    {
        Some(hit) => Some(hit),
        None => wait_for_mdns(|s| s.service_type.contains("pairing"), 2, 300).await,
    };

    let Some(pairing_svc) = pairing_svc else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({
                "ok": false,
                "error": "Could not find phone on local network. Keep the Wireless Debugging QR screen open and try again."
            })),
        );
    };

    if let Err(err) = exec_adb(&["pair", &pairing_svc.host_port, &password], 10000).await {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": err })),
        );
    }

    let connect_svc = match wait_for_mdns(
        |s| s.service_type.contains("connect") && s.ip == pairing_svc.ip,
        8,
        450,
    )
    .await
    {
        Some(hit) => Some(hit),
        None => wait_for_mdns(|s| s.service_type.contains("connect"), 2, 300).await,
    };

    if let Some(ref conn) = connect_svc {
        let _ = exec_adb(&["connect", &conn.host_port], 8000).await;
    }

    let devices = list_adb_devices().await;
    let ready = devices.iter().any(|d| d.state == "device");
    (
        StatusCode::OK,
        Json(json!({
            "ok": ready,
            "pairedAddress": pairing_svc.host_port,
            "connectedAddress": connect_svc.map(|c| c.host_port),
            "devices": devices,
            "error": if ready { Value::Null } else { Value::String("Paired! Tap Auto-Connect once Wireless Debugging finishes starting.".to_string()) }
        })),
    )
}

pub async fn adb_ls_handler(Query(q): Query<LsQuery>) -> impl IntoResponse {
    let serial = q.serial.unwrap_or_default();
    let target_path = q.path.unwrap_or_else(|| "/sdcard/Download".to_string());
    if !is_valid_serial(&serial) || !is_valid_adb_path(&target_path) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": "Invalid device serial or path." })),
        );
    }
    match exec_adb(&["-s", &serial, "shell", "ls", "-la", &target_path], 5000).await {
        Ok(stdout) => {
            let entries = parse_ls_output(&stdout, &target_path);
            (
                StatusCode::OK,
                Json(json!({ "ok": true, "path": target_path, "entries": entries })),
            )
        }
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "ok": false, "error": err })),
        ),
    }
}

fn parse_ls_output(stdout: &str, base_path: &str) -> Vec<AdbFileEntry> {
    let clean_base = base_path.trim_end_matches('/');
    let mut out = Vec::new();
    for line in stdout.lines().map(str::trim) {
        if line.is_empty() || line.starts_with("total ") {
            continue;
        }
        let kind = line.chars().next().unwrap_or('-');
        if !matches!(kind, 'd' | 'l' | '-') {
            continue;
        }
        // Parse first 7 whitespace-delimited columns, keeping remainder as file name (supports spaces)
        let mut rest = line;
        let mut cols: [&str; 7] = [""; 7];
        let mut parsed_all = true;
        for col in &mut cols {
            rest = rest.trim_start();
            if rest.is_empty() {
                parsed_all = false;
                break;
            }
            if let Some(ws_idx) = rest.find(char::is_whitespace) {
                *col = &rest[..ws_idx];
                rest = &rest[ws_idx..];
            } else {
                parsed_all = false;
                break;
            }
        }
        if !parsed_all {
            continue;
        }
        let size = cols[4].parse::<u64>().unwrap_or(0);
        let mut name = rest.trim().to_string();
        if kind == 'l' {
            if let Some((left, _)) = name.split_once(" -> ") {
                name = left.trim().to_string();
            }
        }
        if name == "." || name == ".." || name.is_empty() {
            continue;
        }
        out.push(AdbFileEntry {
            path: format!("{clean_base}/{name}"),
            name,
            is_dir: kind == 'd',
            size,
        });
    }
    out.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then_with(|| a.name.cmp(&b.name)));
    out
}

pub async fn adb_pull_handler(Query(q): Query<LsQuery>) -> impl IntoResponse {
    let serial = q.serial.unwrap_or_default();
    let target_path = q.path.unwrap_or_default();
    if !is_valid_serial(&serial) || !is_valid_adb_path(&target_path) {
        return (StatusCode::BAD_REQUEST, HeaderMap::new(), Bytes::from_static(b"Invalid serial or path"));
    }
    let base_name = target_path.rsplit('/').next().unwrap_or("file").to_string();
    let safe_name: String = base_name
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') { c } else { '_' })
        .collect();
    let ts = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let tmp = std::env::temp_dir().join(format!("localdesk_pull_{ts}_{safe_name}"));
    let tmp_str = tmp.to_string_lossy().to_string();

    let res = exec_adb(&["-s", &serial, "pull", &target_path, &tmp_str], 30000).await;
    if res.is_err() {
        let _ = tokio::fs::remove_file(&tmp).await;
        return (StatusCode::INTERNAL_SERVER_ERROR, HeaderMap::new(), Bytes::from_static(b"ADB pull failed"));
    }
    let data = tokio::fs::read(&tmp).await.unwrap_or_default();
    let _ = tokio::fs::remove_file(&tmp).await;
    let mut headers = HeaderMap::new();
    headers.insert(header::CONTENT_TYPE, "application/octet-stream".parse().unwrap());
    if let Ok(cd) = format!("attachment; filename=\"{safe_name}\"").parse() {
        headers.insert(header::CONTENT_DISPOSITION, cd);
    }
    (StatusCode::OK, headers, Bytes::from(data))
}

pub async fn adb_push_handler(headers: HeaderMap, body: Bytes) -> impl IntoResponse {
    let serial = headers
        .get("x-adb-serial")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let raw_name = headers
        .get("x-file-name")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("upload.bin");
    let dest_dir = headers
        .get("x-adb-dest")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("/sdcard/Download");

    let safe_name: String = raw_name
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("upload.bin")
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') { c } else { '_' })
        .collect();

    if !is_valid_serial(&serial) || !is_valid_adb_path(dest_dir) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": "Invalid device serial or destination" })),
        );
    }

    let clean_dest = dest_dir.trim_end_matches('/');
    let ts = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let tmp = std::env::temp_dir().join(format!("localdesk_push_{ts}_{safe_name}"));
    if tokio::fs::write(&tmp, &body).await.is_err() {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "ok": false, "error": "Failed to write temp file" })),
        );
    }
    let remote = format!("{clean_dest}/{safe_name}");
    let tmp_str = tmp.to_string_lossy().to_string();
    let res = exec_adb(&["-s", &serial, "push", &tmp_str, &remote], 30000).await;
    let _ = tokio::fs::remove_file(&tmp).await;

    match res {
        Ok(_) => (StatusCode::OK, Json(json!({ "ok": true, "path": remote }))),
        Err(err) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "ok": false, "error": err }))),
    }
}

pub async fn adb_open_settings_handler(Json(body): Json<OpenSettingsBody>) -> impl IntoResponse {
    let serial = body.serial.unwrap_or_default();
    let target = body.target.unwrap_or_else(|| "cast".to_string());
    if !is_valid_serial(&serial) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": "Invalid device serial." })),
        );
    }
    let action = match target.as_str() {
        "cast" => "android.settings.CAST_SETTINGS",
        "display" => "android.settings.DISPLAY_SETTINGS",
        "dev_options" => "android.settings.APPLICATION_DEVELOPMENT_SETTINGS",
        "privacy" => "android.settings.PRIVACY_SETTINGS",
        "apps" => "android.settings.APPLICATION_SETTINGS",
        "bluetooth" => "android.settings.BLUETOOTH_SETTINGS",
        "tether" => "android.settings.TETHER_SETTINGS",
        _ => "android.settings.SETTINGS",
    };
    match exec_adb(&["-s", &serial, "shell", "am", "start", "-a", action], 6000).await {
        Ok(_) => (StatusCode::OK, Json(json!({ "ok": true, "action": action }))),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "ok": false, "error": err })),
        ),
    }
}

#[cfg(target_os = "windows")]
fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(((input.len() + 2) / 3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as usize;
        let b1 = if chunk.len() > 1 { chunk[1] as usize } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as usize } else { 0 };
        out.push(TABLE[(b0 >> 2) & 0x3f] as char);
        out.push(TABLE[((b0 & 0x03) << 4) | (b1 >> 4)] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((b1 & 0x0f) << 2) | (b2 >> 6)] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[b2 & 0x3f] as char
        } else {
            '='
        });
    }
    out
}

pub async fn desktop_input_handler(
    headers: HeaderMap,
    Json(body): Json<DesktopInputBody>,
) -> impl IntoResponse {
    let opt_in = headers
        .get("x-localdesk-control")
        .and_then(|v| v.to_str().ok())
        == Some("1");
    if !opt_in {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({ "ok": false, "error": "Missing local control opt-in header" })),
        );
    }
    let Some(action) = body.action.as_deref() else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": "Missing desktop input action" })),
        );
    };

    let nx = body.x.unwrap_or(0.5).clamp(0.0, 1.0);
    let ny = body.y.unwrap_or(0.5).clamp(0.0, 1.0);
    let dx = body.dx.unwrap_or(0.0).clamp(-400.0, 400.0).round() as i32;
    let dy = body.dy.unwrap_or(0.0).clamp(-400.0, 400.0).round() as i32;
    let right_btn = body.button.as_deref() == Some("right");

    let res: Result<(), String> = async {
        if cfg!(target_os = "linux") {
        match action {
            "move" | "click" => {
                if body.x.is_some() || body.y.is_some() {
                    let geom = Command::new("xdotool")
                        .arg("getdisplaygeometry")
                        .output()
                        .await
                        .map_err(|e| e.to_string())?;
                    let txt = String::from_utf8_lossy(&geom.stdout);
                    let mut parts = txt.split_whitespace();
                    let sw = parts
                        .next()
                        .and_then(|s| s.parse::<f64>().ok())
                        .unwrap_or(1920.0);
                    let sh = parts
                        .next()
                        .and_then(|s| s.parse::<f64>().ok())
                        .unwrap_or(1080.0);
                    let px = (nx * sw).round() as i32;
                    let py = (ny * sh).round() as i32;
                    Command::new("xdotool")
                        .args(["mousemove", &px.to_string(), &py.to_string()])
                        .output()
                        .await
                        .map_err(|e| e.to_string())?;
                }
                if action == "click" {
                    Command::new("xdotool")
                        .args(["click", if right_btn { "3" } else { "1" }])
                        .output()
                        .await
                        .map_err(|e| e.to_string())?;
                }
                Ok(())
            }
            "delta_move" => {
                Command::new("xdotool")
                    .args(["mousemove_relative", "--", &dx.to_string(), &dy.to_string()])
                    .output()
                    .await
                    .map_err(|e| e.to_string())?;
                Ok(())
            }
            "scroll" => {
                let dir = if body.delta_y.unwrap_or(0.0) > 0.0 {
                    "5"
                } else {
                    "4"
                };
                Command::new("xdotool")
                    .args(["click", dir])
                    .output()
                    .await
                    .map_err(|e| e.to_string())?;
                Ok(())
            }
            "key" => {
                let mapped = match body.key.as_deref() {
                    Some("enter") => Some("Return"),
                    Some("backspace") => Some("BackSpace"),
                    Some("escape") => Some("Escape"),
                    Some("tab") => Some("Tab"),
                    Some("space") => Some("space"),
                    Some("arrow_left") => Some("Left"),
                    Some("arrow_right") => Some("Right"),
                    Some("arrow_up") => Some("Up"),
                    Some("arrow_down") => Some("Down"),
                    Some("media_play_pause") => Some("XF86AudioPlay"),
                    Some("media_next") => Some("XF86AudioNext"),
                    Some("media_prev") => Some("XF86AudioPrev"),
                    Some("vol_up") => Some("XF86AudioRaiseVolume"),
                    Some("vol_down") => Some("XF86AudioLowerVolume"),
                    Some("vol_mute") => Some("XF86AudioMute"),
                    _ => None,
                };
                if let Some(k) = mapped {
                    Command::new("xdotool")
                        .args(["key", k])
                        .output()
                        .await
                        .map_err(|e| e.to_string())?;
                }
                Ok(())
            }
            "text" => {
                if let Some(t) = body.text.as_deref() {
                    let clean: String = t
                        .chars()
                        .filter(|c| !matches!(c, '\r' | '\n' | '\0'))
                        .take(80)
                        .collect();
                    if !clean.is_empty() {
                        Command::new("xdotool")
                            .args(["type", "--clearmodifiers", &clean])
                            .output()
                            .await
                            .map_err(|e| e.to_string())?;
                    }
                }
                Ok(())
            }
            _ => Ok(()),
        }
    } else if cfg!(target_os = "macos") {
        match action {
            "move" | "click" => {
                let mut py = format!(
                    "import Quartz\nb=Quartz.CGDisplayBounds(Quartz.CGMainDisplayID())\nx=b.origin.x+{nx}*b.size.width\ny=b.origin.y+{ny}*b.size.height\nQuartz.CGEventPost(Quartz.kCGHIDEventTap,Quartz.CGEventCreateMouseEvent(None,Quartz.kCGEventMouseMoved,(x,y),0))\n"
                );
                if action == "click" {
                    let (dn, up, bt) = if right_btn {
                        ("Quartz.kCGEventRightMouseDown", "Quartz.kCGEventRightMouseUp", 1)
                    } else {
                        ("Quartz.kCGEventLeftMouseDown", "Quartz.kCGEventLeftMouseUp", 0)
                    };
                    py.push_str(&format!(
                        "Quartz.CGEventPost(Quartz.kCGHIDEventTap,Quartz.CGEventCreateMouseEvent(None,{dn},(x,y),{bt}))\nQuartz.CGEventPost(Quartz.kCGHIDEventTap,Quartz.CGEventCreateMouseEvent(None,{up},(x,y),{bt}))\n"
                    ));
                }
                Command::new("python3")
                    .args(["-c", &py])
                    .output()
                    .await
                    .map_err(|e| e.to_string())?;
                Ok(())
            }
            "delta_move" => {
                let py = format!(
                    "import Quartz\nloc=Quartz.CGEventGetLocation(Quartz.CGEventCreate(None))\nQuartz.CGEventPost(Quartz.kCGHIDEventTap,Quartz.CGEventCreateMouseEvent(None,Quartz.kCGEventMouseMoved,(loc.x+{dx},loc.y+{dy}),0))\n"
                );
                Command::new("python3")
                    .args(["-c", &py])
                    .output()
                    .await
                    .map_err(|e| e.to_string())?;
                Ok(())
            }
            "key" => {
                let key_str = body.key.as_deref().unwrap_or("");
                if matches!(key_str, "vol_up" | "vol_down" | "vol_mute") {
                    let cmd = match key_str {
                        "vol_up" => "set volume output volume ((output volume of (get volume settings)) + 6)",
                        "vol_down" => "set volume output volume ((output volume of (get volume settings)) - 6)",
                        _ => "set volume output muted (not (output muted of (get volume settings)))",
                    };
                    Command::new("osascript")
                        .args(["-e", cmd])
                        .output()
                        .await
                        .map_err(|e| e.to_string())?;
                } else {
                    let code = match body.key.as_deref() {
                        Some("enter") => Some(36),
                        Some("backspace") => Some(51),
                        Some("escape") => Some(53),
                        Some("tab") => Some(48),
                        Some("space") | Some("media_play_pause") => Some(49),
                        Some("arrow_left") | Some("media_prev") => Some(123),
                        Some("arrow_right") | Some("media_next") => Some(124),
                        Some("arrow_down") => Some(125),
                        Some("arrow_up") => Some(126),
                        _ => None,
                    };
                    if let Some(kc) = code {
                        Command::new("osascript")
                            .args(["-e", &format!("tell application \"System Events\" to key code {kc}")])
                            .output()
                            .await
                            .map_err(|e| e.to_string())?;
                    }
                }
                Ok(())
            }
            "text" => {
                if let Some(t) = body.text.as_deref() {
                    let clean: String = t
                        .chars()
                        .filter(|c| !matches!(c, '\r' | '\n' | '\0'))
                        .take(80)
                        .collect();
                    if !clean.is_empty() {
                        Command::new("osascript")
                            .args([
                                "-e",
                                "on run argv",
                                "-e",
                                "tell application \"System Events\" to keystroke (item 1 of argv)",
                                "-e",
                                "end run",
                                &clean,
                            ])
                            .output()
                            .await
                            .map_err(|e| e.to_string())?;
                    }
                }
                Ok(())
            }
            _ => Ok(()),
        }
    } else if cfg!(target_os = "windows") {
        #[cfg(target_os = "windows")]
        {
            let mut ps = String::new();
            match action {
                "move" | "click" => {
                    let ax = (nx * 65535.0).round() as i32;
                    let ay = (ny * 65535.0).round() as i32;
                    ps = format!(
                        "Add-Type -MemberDefinition '[DllImport(\"user32.dll\")] public static extern void mouse_event(int f,int x,int y,int d,int e);' -Name U -Namespace W; $fx=[W.U]; $fx::mouse_event(0x8001,{ax},{ay},0,0);"
                    );
                    if action == "click" {
                        if right_btn {
                            ps.push_str("$fx::mouse_event(0x0008,0,0,0,0); $fx::mouse_event(0x0010,0,0,0,0);");
                        } else {
                            ps.push_str("$fx::mouse_event(0x0002,0,0,0,0); $fx::mouse_event(0x0004,0,0,0,0);");
                        }
                    }
                }
                "delta_move" => {
                    ps = format!(
                        "Add-Type -MemberDefinition '[DllImport(\"user32.dll\")] public static extern void mouse_event(int f,int x,int y,int d,int e);' -Name U -Namespace W; [W.U]::mouse_event(0x0001,{dx},{dy},0,0);"
                    );
                }
                "key" => {
                    let vk = match body.key.as_deref() {
                        Some("media_play_pause") => Some(0xB3),
                        Some("media_next") => Some(0xB0),
                        Some("media_prev") => Some(0xB1),
                        Some("vol_up") => Some(0xAF),
                        Some("vol_down") => Some(0xAE),
                        Some("vol_mute") => Some(0xAD),
                        _ => None,
                    };
                    if let Some(code) = vk {
                        ps = format!("Add-Type -MemberDefinition '[DllImport(\"user32.dll\")] public static extern void keybd_event(byte v,byte s,int f,int e);' -Name K -Namespace W; [W.K]::keybd_event({code},0,0,0); [W.K]::keybd_event({code},0,2,0);");
                    } else {
                        let sk = match body.key.as_deref() {
                            Some("enter") => Some("{ENTER}"),
                            Some("backspace") => Some("{BS}"),
                            Some("escape") => Some("{ESC}"),
                            Some("tab") => Some("{TAB}"),
                            Some("space") => Some(" "),
                            Some("arrow_left") => Some("{LEFT}"),
                            Some("arrow_right") => Some("{RIGHT}"),
                            Some("arrow_up") => Some("{UP}"),
                            Some("arrow_down") => Some("{DOWN}"),
                            _ => None,
                        };
                        if let Some(k) = sk {
                            ps = format!("Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('{k}');");
                        }
                    }
                }
                "text" => {
                    if let Some(t) = body.text.as_deref() {
                        let clean: String = t
                            .chars()
                            .filter(|c| !matches!(c, '\r' | '\n' | '\0'))
                            .take(80)
                            .collect();
                        if !clean.is_empty() {
                            let b64_text = encode_base64(clean.as_bytes());
                            ps = format!(
                                "Add-Type -AssemblyName System.Windows.Forms; $t=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('{b64_text}')); $esc=[Text.RegularExpressions.Regex]::Replace($t,'([+^%~(){{}}\\[\\]])','{{$1}}'); [System.Windows.Forms.SendKeys]::SendWait($esc);"
                            );
                        }
                    }
                }
                _ => {}
            }
            if !ps.is_empty() {
                let utf16: Vec<u8> = ps.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
                let enc = encode_base64(&utf16);
                Command::new("powershell")
                    .args(["-NoProfile", "-EncodedCommand", &enc])
                    .output()
                    .await
                    .map_err(|e| e.to_string())?;
            }
            Ok(())
        }
        #[cfg(not(target_os = "windows"))]
        {
            Ok(())
        }
    } else {
        Err("Unsupported OS platform".to_string())
    }
    }.await;

    match res {
        Ok(()) => (StatusCode::OK, Json(json!({ "ok": true }))),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "ok": false, "error": err })),
        ),
    }
}

pub async fn smartview_status_handler() -> impl IntoResponse {
    let plat = std::env::consts::OS;
    let host = std::env::var("HOSTNAME")
        .or_else(|_| std::env::var("COMPUTERNAME"))
        .unwrap_or_else(|_| "LocalDesk-PC".to_string());
    let receiver_available = matches!(plat, "windows" | "macos")
        || check_binary("gnome-network-displays", &["--help"]).await;
    let receiver_mode = match plat {
        "windows" => "miracast-windows",
        "macos" => "airplay-macos",
        "linux" if receiver_available => "miracast-linux",
        _ => "browser-cast",
    };
    Json(json!({
        "ok": true,
        "platform": plat,
        "receiverName": host,
        "receiverAvailable": receiver_available,
        "receiverMode": receiver_mode,
        "discoveredDisplays": []
    }))
}

pub async fn smartview_launch_handler(Json(body): Json<SmartViewLaunchBody>) -> impl IntoResponse {
    let target = body.target.unwrap_or_else(|| "receiver".to_string());
    if target == "phone_smartview" {
        if let Some(serial) = body.serial.as_deref() {
            if is_valid_serial(serial) {
                if exec_adb(&["-s", serial, "shell", "am", "start", "-n", "com.samsung.android.smartmirroring/.CastingSettingsActivity"], 3000).await.is_ok() {
                    return (StatusCode::OK, Json(json!({ "ok": true, "launched": "samsung-smartview" })));
                }
                if exec_adb(&["-s", serial, "shell", "am", "start", "-a", "android.settings.CAST_SETTINGS"], 3000).await.is_ok() {
                    return (StatusCode::OK, Json(json!({ "ok": true, "launched": "android-cast" })));
                }
            }
        }
    }

    if cfg!(target_os = "windows") {
        let _ = Command::new("explorer.exe").args(["ms-projection:"]).output().await;
        return (StatusCode::OK, Json(json!({
            "ok": true,
            "launched": "windows-wireless-display",
            "message": "Opened Windows Wireless Display receiver — tap this PC in your phone Smart View."
        })));
    }
    if cfg!(target_os = "macos") {
        let _ = Command::new("open").args(["x-apple.systempreferences:com.apple.AirDrop-Handoff-Settings.extension"]).output().await;
        return (StatusCode::OK, Json(json!({
            "ok": true,
            "launched": "macos-airplay-receiver",
            "message": "Opened macOS AirPlay Receiver settings — tap Screen Mirroring on your phone."
        })));
    }
    (StatusCode::OK, Json(json!({
        "ok": true,
        "launched": "localdesk-smartview-bridge",
        "message": "LocalDesk Smart View bridge is ready — open Smart View / Cast on your phone or scan QR."
    })))
}

pub async fn ws_adb_handler(
    ws: WebSocketUpgrade,
    Query(q): Query<WsAdbQuery>,
    State(native_phones): State<NativePhonesMap>,
    State(control_token): State<ControlToken>,
) -> impl IntoResponse {
    ws.on_upgrade(move |socket| async move {
        if q.role.as_deref() == Some("android") {
            handle_android_companion_socket(socket, q, native_phones).await;
        } else {
            handle_adb_socket(socket, native_phones, control_token).await;
        }
    })
}

async fn handle_android_companion_socket(
    mut socket: WebSocket,
    q: WsAdbQuery,
    native_phones: NativePhonesMap,
) {
    let raw_code: String = q
        .code
        .as_deref()
        .unwrap_or("LOCALDESK")
        .trim()
        .to_uppercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ':' | '-'))
        .take(24)
        .collect();
    let code = if raw_code.is_empty() {
        "LOCALDESK".to_string()
    } else {
        raw_code
    };
    let auth_hash = q.auth.unwrap_or_default().trim().to_lowercase();
    if auth_hash.len() != 64 || !auth_hash.chars().all(|c| c.is_ascii_hexdigit()) {
        let _ = socket.close().await;
        return;
    }

    let serial = format!("native:{code}");
    let model: String = q
        .model
        .unwrap_or_else(|| "Android".to_string())
        .chars()
        .take(48)
        .collect();
    let width = q.w.unwrap_or(1080).clamp(360, 4096);
    let height = q.h.unwrap_or(2400).clamp(480, 4096);

    let (ctrl_tx, mut ctrl_rx) = mpsc::unbounded_channel::<Vec<u8>>();
    let viewer_tx = Arc::new(RwLock::new(None::<mpsc::Sender<Vec<u8>>>));
    let client = NativeAndroidClient {
        serial: serial.clone(),
        code,
        auth_hash,
        model,
        width,
        height,
        ctrl_tx,
        viewer_tx: viewer_tx.clone(),
    };
    native_phones.write().await.insert(serial.clone(), client);

    let (mut ws_tx, mut ws_rx) = socket.split();
    loop {
        tokio::select! {
            inbound = ws_rx.next() => {
                match inbound {
                    Some(Ok(Message::Binary(bytes))) => {
                        if let Some(ref vtx) = *viewer_tx.read().await {
                            let _ = vtx.try_send(bytes);
                        }
                    }
                    Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                    _ => {}
                }
            }
            ctrl = ctrl_rx.recv() => {
                let Some(bytes) = ctrl else { break; };
                if ws_tx.send(Message::Binary(bytes)).await.is_err() {
                    break;
                }
            }
        }
    }

    let mut guard = native_phones.write().await;
    if let Some(existing) = guard.get(&serial) {
        if Arc::ptr_eq(&existing.viewer_tx, &viewer_tx) {
            guard.remove(&serial);
        }
    }
}

async fn handle_adb_socket(
    socket: WebSocket,
    native_phones: NativePhonesMap,
    control_token: ControlToken,
) {
    let (mut ws_tx, mut ws_rx) = socket.split();
    let (frame_tx, mut frame_rx) = mpsc::channel::<Vec<u8>>(16);

    let writer = tokio::spawn(async move {
        while let Some(bytes) = frame_rx.recv().await {
            if ws_tx.send(Message::Binary(bytes)).await.is_err() {
                break;
            }
        }
    });

    let mut active_serial: Option<String> = None;
    let mut active_native: Option<NativeAndroidClient> = None;
    let mut shell_child: Option<Child> = None;
    let mut stream_task: Option<tokio::task::JoinHandle<()>> = None;

    while let Some(Ok(frame)) = ws_rx.next().await {
        if let Message::Binary(bytes) = frame {
            if let Some(ref native) = active_native {
                let _ = native.ctrl_tx.send(bytes);
            }
            continue;
        }
        let Message::Text(raw) = frame else {
            continue;
        };
        let Ok(msg) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        let msg_type = msg.get("type").and_then(|v| v.as_str()).unwrap_or("");

        match msg_type {
            "start" => {
                let serial = msg.get("serial").and_then(|v| v.as_str()).unwrap_or("");
                if !is_valid_serial(serial) {
                    continue;
                }
                if let Some(t) = stream_task.take() {
                    t.abort();
                }
                if let Some(mut ch) = shell_child.take() {
                    let _ = ch.kill().await;
                }
                if let Some(prev) = active_native.take() {
                    let mut v = prev.viewer_tx.write().await;
                    if v.as_ref().is_some_and(|tx| tx.same_channel(&frame_tx)) {
                        *v = None;
                    }
                }

                if serial.starts_with("native:") {
                    let supplied_auth = msg
                        .get("auth")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .trim()
                        .to_lowercase();
                    let found = native_phones.read().await.get(serial).cloned();
                    match found {
                        Some(native) if const_time_eq(&supplied_auth, &native.auth_hash) => {
                            *native.viewer_tx.write().await = Some(frame_tx.clone());
                            active_native = Some(native);
                            active_serial = Some(serial.to_string());
                        }
                        _ => {
                            active_serial = None;
                            break;
                        }
                    }
                    continue;
                }

                let supplied_ctrl = msg
                    .get("controlToken")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim();
                if !const_time_eq(supplied_ctrl, &control_token) {
                    active_serial = None;
                    break;
                }

                active_serial = Some(serial.to_string());
                shell_child = Command::new("adb")
                    .args(["-s", serial, "shell"])
                    .stdin(Stdio::piped())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn()
                    .ok();

                let serial_owned = serial.to_string();
                let quality = msg
                    .get("quality")
                    .and_then(|v| v.as_str())
                    .unwrap_or("balanced")
                    .to_string();
                let tx_clone = frame_tx.clone();
                stream_task = Some(tokio::spawn(async move {
                    stream_android_screen(serial_owned, quality, tx_clone).await;
                }));
            }
            "stop" => {
                if let Some(t) = stream_task.take() {
                    t.abort();
                }
                if let Some(mut ch) = shell_child.take() {
                    let _ = ch.kill().await;
                }
                if let Some(prev) = active_native.take() {
                    let mut v = prev.viewer_tx.write().await;
                    if v.as_ref().is_some_and(|tx| tx.same_channel(&frame_tx)) {
                        *v = None;
                    }
                }
                active_serial = None;
            }
            _ if active_native.is_some() => {
                // Reject unencrypted JSON commands for E2EE native Android devices
                continue;
            }
            "tap" if active_serial.is_some() => {
                let x = msg.get("x").and_then(|v| v.as_f64()).unwrap_or(0.0).max(0.0).round() as u32;
                let y = msg.get("y").and_then(|v| v.as_f64()).unwrap_or(0.0).max(0.0).round() as u32;
                write_shell_cmd(&mut shell_child, &format!("input tap {x} {y}\n")).await;
            }
            "swipe" if active_serial.is_some() => {
                let x1 = msg.get("x1").and_then(|v| v.as_f64()).unwrap_or(0.0).max(0.0).round() as u32;
                let y1 = msg.get("y1").and_then(|v| v.as_f64()).unwrap_or(0.0).max(0.0).round() as u32;
                let x2 = msg.get("x2").and_then(|v| v.as_f64()).unwrap_or(0.0).max(0.0).round() as u32;
                let y2 = msg.get("y2").and_then(|v| v.as_f64()).unwrap_or(0.0).max(0.0).round() as u32;
                let dur = msg
                    .get("duration")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(180.0)
                    .clamp(80.0, 1500.0)
                    .round() as u32;
                write_shell_cmd(
                    &mut shell_child,
                    &format!("input swipe {x1} {y1} {x2} {y2} {dur}\n"),
                )
                .await;
            }
            "key" if active_serial.is_some() => {
                let kc = msg.get("keycode").and_then(|v| v.as_str()).unwrap_or("");
                if is_allowed_keycode(kc) {
                    write_shell_cmd(&mut shell_child, &format!("input keyevent {kc}\n")).await;
                }
            }
            "text" if active_serial.is_some() => {
                if let Some(txt) = msg.get("text").and_then(|v| v.as_str()) {
                    let escaped = escape_adb_text(&txt.chars().take(120).collect::<String>());
                    if !escaped.is_empty() {
                        write_shell_cmd(&mut shell_child, &format!("input text {escaped}\n")).await;
                    }
                }
            }
            _ => {}
        }
    }

    if let Some(t) = stream_task.take() {
        t.abort();
    }
    if let Some(mut ch) = shell_child.take() {
        let _ = ch.kill().await;
    }
    if let Some(prev) = active_native.take() {
        let mut v = prev.viewer_tx.write().await;
        if v.as_ref().is_some_and(|tx| tx.same_channel(&frame_tx)) {
            *v = None;
        }
    }
    writer.abort();
}

async fn write_shell_cmd(child: &mut Option<Child>, cmd: &str) {
    if let Some(ch) = child.as_mut() {
        if let Some(stdin) = ch.stdin.as_mut() {
            let _ = stdin.write_all(cmd.as_bytes()).await;
        }
    }
}

fn escape_adb_text(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            ' ' => out.push_str("%s"),
            '"' | '\'' | '<' | '>' | '|' | ';' | '&' | '$' | '`' | '(' | ')' => {
                out.push('\\');
                out.push(ch);
            }
            _ => out.push(ch),
        }
    }
    out
}

async fn stream_android_screen(serial: String, quality: String, tx: mpsc::Sender<Vec<u8>>) {
    let has_ffmpeg = check_binary("ffmpeg", &["-version"]).await;
    if has_ffmpeg {
        let (size, bitrate, fps) = match quality.as_str() {
            "high" => ("1080x2400", "6000000", "30"),
            "fast" => ("540x1200", "1500000", "24"),
            _ => ("720x1600", "3500000", "30"),
        };

        let mut rec = match Command::new("adb")
            .args([
                "-s",
                &serial,
                "exec-out",
                "screenrecord",
                "--output-format=h264",
                &format!("--bit-rate={bitrate}"),
                &format!("--size={size}"),
                "--time-limit=180",
                "-",
            ])
            .stdout(Stdio::piped())
            .spawn()
        {
            Ok(c) => c,
            Err(_) => return screencap_loop(&serial, &tx).await,
        };

        let mut ff = match Command::new("ffmpeg")
            .args([
                "-fflags",
                "nobuffer",
                "-flags",
                "low_delay",
                "-f",
                "h264",
                "-i",
                "pipe:0",
                "-f",
                "image2pipe",
                "-vcodec",
                "mjpeg",
                "-q:v",
                "6",
                "-r",
                fps,
                "pipe:1",
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
        {
            Ok(c) => c,
            Err(_) => {
                let _ = rec.kill().await;
                return screencap_loop(&serial, &tx).await;
            }
        };

        if let (Some(mut r_out), Some(mut f_in)) = (rec.stdout.take(), ff.stdin.take()) {
            tokio::spawn(async move {
                let _ = tokio::io::copy(&mut r_out, &mut f_in).await;
            });
        }

        if let Some(mut f_out) = ff.stdout.take() {
            let mut mjpeg_buf = Vec::with_capacity(64 * 1024);
            let mut chunk = [0u8; 16384];
            let mut sent_any = false;
            loop {
                let n = match timeout(Duration::from_millis(3200), f_out.read(&mut chunk)).await {
                    Ok(Ok(0)) | Err(_) => break,
                    Ok(Ok(n)) => n,
                    Ok(Err(_)) => break,
                };
                if mjpeg_buf.len() + n > MAX_MJPEG_BUF {
                    mjpeg_buf.clear();
                    continue;
                }
                mjpeg_buf.extend_from_slice(&chunk[..n]);
                while let Some((frame, consumed)) = extract_jpeg_frame(&mjpeg_buf) {
                    sent_any = true;
                    if tx.send(frame).await.is_err() {
                        let _ = rec.kill().await;
                        let _ = ff.kill().await;
                        return;
                    }
                    mjpeg_buf.drain(..consumed);
                }
            }
            let _ = rec.kill().await;
            let _ = ff.kill().await;
            if !sent_any {
                screencap_loop(&serial, &tx).await;
            }
            return;
        }
        let _ = rec.kill().await;
        let _ = ff.kill().await;
    }

    screencap_loop(&serial, &tx).await;
}

fn extract_jpeg_frame(buf: &[u8]) -> Option<(Vec<u8>, usize)> {
    let start = buf.windows(2).position(|w| w == [0xff, 0xd8])?;
    let end_rel = buf[start + 2..].windows(2).position(|w| w == [0xff, 0xd9])?;
    let end = start + 2 + end_rel + 2;
    Some((buf[start..end].to_vec(), end))
}

async fn screencap_loop(serial: &str, tx: &mpsc::Sender<Vec<u8>>) {
    loop {
        if let Ok(Ok(out)) = timeout(
            Duration::from_millis(3000),
            Command::new("adb")
                .args(["-s", serial, "exec-out", "screencap", "-p"])
                .output(),
        )
        .await
        {
            if !out.stdout.is_empty() && tx.send(out.stdout).await.is_err() {
                break;
            }
        }
        sleep(Duration::from_millis(30)).await;
    }
}
