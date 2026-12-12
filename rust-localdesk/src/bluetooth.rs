use axum::{response::IntoResponse, Json};
use local_ip_address::list_afinet_netifas;
use serde::Serialize;
#[allow(unused_imports)]
use serde_json::{json, Value};
use std::net::IpAddr;
#[allow(unused_imports)]
use std::time::Duration;
#[allow(unused_imports)]
use tokio::{process::Command, time::timeout};

use crate::adb::{exec_adb, list_adb_devices, list_mdns_services};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BtInterface {
    pub name: String,
    pub ip: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BluetoothNetworkInfo {
    pub bt_pan_active: bool,
    pub bt_pan_urls: Vec<String>,
    pub bt_gateway_ips: Vec<String>,
    pub interfaces: Vec<BtInterface>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PairedBluetoothDevice {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub address: Option<String>,
    pub connected: bool,
    pub source: String,
}

pub fn detect_bluetooth_network(proto: &str, port: u16) -> BluetoothNetworkInfo {
    let mut bt_pan_urls = Vec::new();
    let mut bt_gateway_ips = Vec::new();
    let mut interfaces = Vec::new();

    if let Ok(netifas) = list_afinet_netifas() {
        for (name, ip) in netifas {
            let IpAddr::V4(v4) = ip else {
                continue;
            };
            if v4.is_loopback() || v4.is_link_local() {
                continue;
            }
            let lower = name.to_lowercase();
            let ip_str = v4.to_string();
            let is_bt_iface = lower.contains("bnep")
                || lower.contains("bluetooth")
                || lower.starts_with("pan")
                || lower.starts_with("bt");
            let is_bt_subnet =
                ip_str.starts_with("192.168.44.") || ip_str.starts_with("172.20.10.");

            if !is_bt_iface && !is_bt_subnet {
                continue;
            }

            interfaces.push(BtInterface {
                name,
                ip: ip_str.clone(),
            });
            bt_pan_urls.push(format!("{proto}://{ip_str}:{port}"));

            let octets = v4.octets();
            let gw = format!("{}.{}.{}.1", octets[0], octets[1], octets[2]);
            if gw != ip_str && !bt_gateway_ips.contains(&gw) {
                bt_gateway_ips.push(gw);
            }
        }
    }

    BluetoothNetworkInfo {
        bt_pan_active: !interfaces.is_empty(),
        bt_pan_urls,
        bt_gateway_ips,
        interfaces,
    }
}

pub fn list_lan_urls(proto: &str, port: u16) -> Vec<String> {
    let mut ips = Vec::new();
    if let Ok(netifas) = list_afinet_netifas() {
        for (name, ip) in netifas {
            let IpAddr::V4(v4) = ip else {
                continue;
            };
            if v4.is_loopback() || v4.is_link_local() {
                continue;
            }
            let lower = name.to_lowercase();
            if lower.starts_with("docker")
                || lower.starts_with("br-")
                || lower.starts_with("veth")
                || lower.starts_with("utun")
                || lower.starts_with("tun")
                || lower.starts_with("wg")
            {
                continue;
            }
            ips.push(v4.to_string());
        }
    }
    ips.sort_by_key(|ip| {
        if ip.starts_with("192.168.") {
            0
        } else if ip.starts_with("10.") {
            1
        } else if ip.starts_with("172.17.") {
            3
        } else {
            2
        }
    });
    ips.into_iter()
        .map(|ip| format!("{proto}://{ip}:{port}"))
        .collect()
}

#[allow(unused_mut)]
pub async fn list_os_paired_bluetooth_devices() -> Vec<PairedBluetoothDevice> {
    let mut out = Vec::new();

    #[cfg(target_os = "linux")]
    {
        let all = timeout(
            Duration::from_millis(1500),
            Command::new("bluetoothctl").arg("devices").output(),
        )
        .await;
        let conn = timeout(
            Duration::from_millis(1500),
            Command::new("bluetoothctl")
                .args(["devices", "Connected"])
                .output(),
        )
        .await;

        let mut connected_set = std::collections::HashSet::new();
        if let Ok(Ok(res)) = conn {
            let text = String::from_utf8_lossy(&res.stdout);
            for line in text.lines() {
                if let Some((addr, _)) = parse_btctl_line(line) {
                    connected_set.insert(addr);
                }
            }
        }
        if let Ok(Ok(res)) = all {
            let text = String::from_utf8_lossy(&res.stdout);
            for line in text.lines() {
                if let Some((addr, name)) = parse_btctl_line(line) {
                    let is_conn = connected_set.contains(&addr);
                    out.push(PairedBluetoothDevice {
                        name,
                        address: Some(addr),
                        connected: is_conn,
                        source: "bluetoothctl".to_string(),
                    });
                }
            }
        }
    }

    #[cfg(target_os = "macos")]
    {
        if let Ok(Ok(res)) = timeout(
            Duration::from_millis(2500),
            Command::new("system_profiler")
                .args(["SPBluetoothDataType", "-json"])
                .output(),
        )
        .await
        {
            if let Ok(parsed) = serde_json::from_slice::<Value>(&res.stdout) {
                if let Some(root) = parsed
                    .get("SPBluetoothDataType")
                    .and_then(|v| v.as_array())
                    .and_then(|a| a.first())
                {
                    collect_macos_bt(root.get("device_connected"), true, &mut out);
                    collect_macos_bt(root.get("device_not_connected"), false, &mut out);
                }
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        if let Ok(Ok(res)) = timeout(
            Duration::from_millis(2500),
            Command::new("powershell")
                .args([
                    "-NoProfile",
                    "-Command",
                    "Get-PnpDevice -Class Bluetooth | Select-Object FriendlyName,Status | ConvertTo-Json -Compress",
                ])
                .output(),
        )
        .await
        {
            if let Ok(val) = serde_json::from_slice::<Value>(&res.stdout) {
                let items = match val {
                    Value::Array(arr) => arr,
                    other => vec![other],
                };
                for item in items {
                    let Some(name) = item.get("FriendlyName").and_then(|v| v.as_str()) else {
                        continue;
                    };
                    let lower = name.to_lowercase();
                    if lower.contains("adapter")
                        || lower.contains("enumerator")
                        || lower.contains("radio")
                        || lower.contains("le generic")
                    {
                        continue;
                    }
                    let status = item.get("Status").and_then(|v| v.as_str()).unwrap_or("");
                    out.push(PairedBluetoothDevice {
                        name: name.to_string(),
                        address: None,
                        connected: status == "OK",
                        source: "windows-bt".to_string(),
                    });
                }
            }
        }
    }

    out
}

#[cfg(target_os = "linux")]
fn parse_btctl_line(line: &str) -> Option<(String, String)> {
    let trimmed = line.trim();
    let rest = trimmed.strip_prefix("Device ")?;
    let mut parts = rest.splitn(2, ' ');
    let addr = parts.next()?.trim().to_uppercase();
    let name = parts.next()?.trim().to_string();
    if addr.len() == 17 && !name.is_empty() {
        Some((addr, name))
    } else {
        None
    }
}

#[cfg(target_os = "macos")]
fn collect_macos_bt(val: Option<&Value>, connected: bool, out: &mut Vec<PairedBluetoothDevice>) {
    let Some(arr) = val.and_then(|v| v.as_array()) else {
        return;
    };
    for entry in arr {
        let Some(obj) = entry.as_object() else {
            continue;
        };
        for (name, details) in obj {
            let addr = details
                .get("device_address")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            out.push(PairedBluetoothDevice {
                name: name.clone(),
                address: addr,
                connected,
                source: "macos-bt".to_string(),
            });
        }
    }
}

pub async fn bluetooth_status_handler() -> impl IntoResponse {
    let net = detect_bluetooth_network("http", 3000);
    let (paired_devices, adb_devices) =
        tokio::join!(list_os_paired_bluetooth_devices(), list_adb_devices());
    Json(json!({
        "ok": true,
        "btPanActive": net.bt_pan_active,
        "btPanUrls": net.bt_pan_urls,
        "btGatewayIps": net.bt_gateway_ips,
        "interfaces": net.interfaces,
        "pairedDevices": paired_devices,
        "adbDevices": adb_devices,
    }))
}

pub async fn bluetooth_connect_handler() -> impl IntoResponse {
    let net = detect_bluetooth_network("http", 3000);
    let paired_devices = list_os_paired_bluetooth_devices().await;
    let mut adb_devices = list_adb_devices().await;
    let mut ready = adb_devices.iter().find(|d| d.state == "device").cloned();

    if ready.is_none() {
        for gw in &net.bt_gateway_ips {
            let target = format!("{gw}:5555");
            if exec_adb(&["connect", &target], 4500).await.is_ok() {
                adb_devices = list_adb_devices().await;
                ready = adb_devices.iter().find(|d| d.state == "device").cloned();
                if ready.is_some() {
                    break;
                }
            }
        }
    }

    if ready.is_none() {
        let services = list_mdns_services().await;
        for svc in services
            .into_iter()
            .filter(|s| s.service_type.contains("connect"))
        {
            if exec_adb(&["connect", &svc.host_port], 4500).await.is_ok() {
                adb_devices = list_adb_devices().await;
                ready = adb_devices.iter().find(|d| d.state == "device").cloned();
                if ready.is_some() {
                    break;
                }
            }
        }
    }

    let ok = ready.is_some()
        || net.bt_pan_active
        || paired_devices.iter().any(|d| d.connected);

    let message = if let Some(ref dev) = ready {
        format!(
            "Connected via Bluetooth & mirroring {}",
            dev.model.as_deref().unwrap_or(&dev.serial)
        )
    } else if net.bt_pan_active {
        "Bluetooth PAN link active! Scan QR to start mirroring and sharing over Bluetooth."
            .to_string()
    } else {
        "Pair your phone over Bluetooth & turn on Bluetooth Tethering on your phone, then retry."
            .to_string()
    };

    Json(json!({
        "ok": ok,
        "btPanActive": net.bt_pan_active,
        "btPanUrls": net.bt_pan_urls,
        "btGatewayIps": net.bt_gateway_ips,
        "interfaces": net.interfaces,
        "pairedDevices": paired_devices,
        "devices": adb_devices,
        "connectedAddress": ready.map(|d| d.serial),
        "message": message,
    }))
}
