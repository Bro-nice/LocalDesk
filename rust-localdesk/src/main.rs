mod adb;
mod bluetooth;
mod ws_relay;

use axum::{
    body::Body,
    extract::{ConnectInfo, DefaultBodyLimit, FromRef, State},
    http::{header, HeaderMap, HeaderName, HeaderValue, Method, Request, StatusCode},
    middleware::{self, Next},
    response::{Html, IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use serde_json::json;
use std::{
    collections::hash_map::RandomState,
    hash::{BuildHasher, Hasher},
    io::Read,
    net::{IpAddr, SocketAddr},
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};

use crate::adb::{new_native_phones_map, NativePhonesMap};
use crate::ws_relay::{new_relay_state, RelayState};

const INDEX_HTML: &str = include_str!("../../public/localdesk.html");
const ICON_SVG: &str = include_str!("../../public/icon.svg");
const ICON_MASKABLE_SVG: &str = include_str!("../../public/icon-maskable.svg");
const MANIFEST_JSON: &str = include_str!("../../public/manifest.json");
const SW_JS: &str = include_str!("../../public/sw.js");
const ROBOTS_TXT: &str = include_str!("../../public/robots.txt");
const PWA_192_PNG: &[u8] = include_bytes!("../../public/pwa-192x192.png");
const PWA_512_PNG: &[u8] = include_bytes!("../../public/pwa-512x512.png");
const PWA_MASKABLE_512_PNG: &[u8] = include_bytes!("../../public/pwa-maskable-512x512.png");
const APPLE_TOUCH_ICON_PNG: &[u8] = include_bytes!("../../public/apple-touch-icon.png");

pub type ControlToken = Arc<String>;

#[derive(Clone)]
struct AppState {
    relay: RelayState,
    native_phones: NativePhonesMap,
    control_token: ControlToken,
}

impl FromRef<AppState> for RelayState {
    fn from_ref(state: &AppState) -> Self {
        state.relay.clone()
    }
}

impl FromRef<AppState> for NativePhonesMap {
    fn from_ref(state: &AppState) -> Self {
        state.native_phones.clone()
    }
}

impl FromRef<AppState> for ControlToken {
    fn from_ref(state: &AppState) -> Self {
        state.control_token.clone()
    }
}

pub fn const_time_eq(a: &str, b: &str) -> bool {
    if a.is_empty() || a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.bytes().zip(b.bytes()) {
        diff |= x ^ y;
    }
    diff == 0
}

pub fn extract_bearer_token(headers: &HeaderMap) -> Option<&str> {
    if let Some(auth) = headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()) {
        let trimmed = auth.trim();
        if trimmed.len() > 7 && trimmed[..7].eq_ignore_ascii_case("bearer ") {
            return Some(trimmed[7..].trim());
        }
    }
    headers
        .get("x-localdesk-token")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn generate_boot_control_token() -> String {
    if let Ok(env_tok) = std::env::var("LOCALDESK_CONTROL_TOKEN") {
        let trimmed = env_tok.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    let mut bytes = [0u8; 32];
    if let Ok(mut f) = std::fs::File::open("/dev/urandom") {
        if f.read_exact(&mut bytes).is_ok() {
            return bytes.iter().map(|b| format!("{b:02x}")).collect();
        }
    }
    let mut out = String::with_capacity(64);
    for i in 0..8u64 {
        let mut h = RandomState::new().build_hasher();
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        h.write_u128(nanos);
        h.write_u64(i);
        h.write_u32(std::process::id());
        out.push_str(&format!("{:016x}", h.finish()));
    }
    out[..64].to_string()
}

fn app_url_host() -> Option<String> {
    let raw = std::env::var("APP_URL").ok()?;
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed == "MY_APP_URL" {
        return None;
    }
    let rest = trimmed
        .strip_prefix("https://")
        .or_else(|| trimmed.strip_prefix("http://"))
        .unwrap_or(trimmed);
    let host = rest.split('/').next()?.trim().to_ascii_lowercase();
    if host.is_empty() {
        None
    } else {
        Some(host)
    }
}

fn extract_origin_host(origin: &str) -> Option<(String, String)> {
    let rest = origin
        .strip_prefix("https://")
        .or_else(|| origin.strip_prefix("http://"))?;
    let host = rest.split('/').next()?.trim().to_ascii_lowercase();
    if host.is_empty() {
        return None;
    }
    let hostname = if host.starts_with('[') {
        host.split(']')
            .next()
            .map(|s| format!("{s}]"))
            .unwrap_or_else(|| host.clone())
    } else {
        host.split(':').next().unwrap_or(&host).to_string()
    };
    Some((host, hostname))
}

fn is_allowed_origin(origin: &str, host_header: &str) -> bool {
    let Some((origin_host, origin_hostname)) = extract_origin_host(origin) else {
        return false;
    };
    if !host_header.is_empty() && origin_host == host_header.to_ascii_lowercase() {
        return true;
    }
    if matches!(origin_hostname.as_str(), "localhost" | "127.0.0.1" | "[::1]") {
        return true;
    }
    if let Some(app_host) = app_url_host() {
        if origin_host == app_host {
            return true;
        }
    }
    origin_hostname.ends_with(".run.app")
}

fn is_lan_ip_host(hostname: &str) -> bool {
    if hostname.starts_with("192.168.") || hostname.starts_with("10.") {
        return true;
    }
    if let Some(rest) = hostname.strip_prefix("172.") {
        if let Some(second) = rest.split('.').next().and_then(|s| s.parse::<u8>().ok()) {
            return (16..=31).contains(&second);
        }
    }
    false
}

fn is_trusted_host_request(headers: &HeaderMap, remote_ip: Option<IpAddr>) -> bool {
    let host_header = headers
        .get("x-forwarded-host")
        .or_else(|| headers.get(header::HOST))
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split(',').next())
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let hostname = if host_header.starts_with('[') {
        host_header
            .split(']')
            .next()
            .map(|s| format!("{s}]"))
            .unwrap_or_else(|| host_header.clone())
    } else {
        host_header.split(':').next().unwrap_or("").to_string()
    };
    if is_lan_ip_host(&hostname) {
        return false;
    }
    if remote_ip.is_some_and(|ip| ip.is_loopback())
        && matches!(hostname.as_str(), "localhost" | "127.0.0.1" | "[::1]")
    {
        return true;
    }
    if let Some(app_host) = app_url_host() {
        if host_header == app_host {
            return true;
        }
    }
    false
}

async fn security_headers_middleware(req: Request<Body>, next: Next) -> Response {
    let origin = req
        .headers()
        .get(header::ORIGIN)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let host_header = req
        .headers()
        .get("x-forwarded-host")
        .or_else(|| req.headers().get(header::HOST))
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split(',').next())
        .unwrap_or("")
        .trim()
        .to_string();

    if let Some(ref orig) = origin {
        if !is_allowed_origin(orig, &host_header) {
            return (
                StatusCode::FORBIDDEN,
                Json(json!({ "ok": false, "error": "Origin not allowed" })),
            )
                .into_response();
        }
    }

    let mut res = if req.method() == Method::OPTIONS {
        StatusCode::NO_CONTENT.into_response()
    } else {
        next.run(req).await
    };

    let h = res.headers_mut();
    h.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    h.insert(
        HeaderName::from_static("permissions-policy"),
        HeaderValue::from_static(
            "camera=(self), microphone=(self), display-capture=(self), usb=(self)",
        ),
    );
    h.insert(
        HeaderName::from_static("content-security-policy"),
        HeaderValue::from_static(
            "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob: data:; connect-src 'self' ws: wss: http://127.0.0.1:3845 ws://127.0.0.1:3845 https:; font-src 'self' data:; object-src 'none'; base-uri 'self';",
        ),
    );
    if let Some(orig) = origin {
        if let Ok(hv) = HeaderValue::from_str(&orig) {
            h.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, hv);
            h.insert(header::VARY, HeaderValue::from_static("Origin"));
        }
        h.insert(
            header::ACCESS_CONTROL_ALLOW_METHODS,
            HeaderValue::from_static("GET,POST,OPTIONS"),
        );
        h.insert(
            header::ACCESS_CONTROL_ALLOW_HEADERS,
            HeaderValue::from_static(
                "Content-Type,Authorization,X-LocalDesk-Control,X-Adb-Serial,X-File-Name,X-Adb-Dest",
            ),
        );
    }
    res
}

async fn require_control_auth(
    State(control_token): State<ControlToken>,
    req: Request<Body>,
    next: Next,
) -> Response {
    let supplied = extract_bearer_token(req.headers()).unwrap_or("");
    if !const_time_eq(supplied, &control_token) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "ok": false, "error": "Host authorization required" })),
        )
            .into_response();
    }
    next.run(req).await
}

#[tokio::main]
async fn main() {
    let control_token = Arc::new(generate_boot_control_token());
    let state = AppState {
        relay: new_relay_state(),
        native_phones: new_native_phones_map(),
        control_token,
    };

    let protected_routes = Router::new()
        .route("/api/bluetooth/connect", post(bluetooth::bluetooth_connect_handler))
        .route("/api/smartview/launch", post(adb::smartview_launch_handler))
        .route("/api/desktop/input", post(adb::desktop_input_handler))
        .route("/api/adb/pair", post(adb::adb_pair_handler))
        .route("/api/adb/connect", post(adb::adb_connect_handler))
        .route("/api/adb/discover", get(adb::adb_discover_handler))
        .route("/api/adb/auto-connect", post(adb::adb_auto_connect_handler))
        .route("/api/adb/qr-pair", post(adb::adb_qr_pair_handler))
        .route("/api/adb/ls", get(adb::adb_ls_handler))
        .route("/api/adb/pull", get(adb::adb_pull_handler))
        .route(
            "/api/adb/push",
            post(adb::adb_push_handler).layer(DefaultBodyLimit::max(50 * 1024 * 1024)),
        )
        .route("/api/adb/open-settings", post(adb::adb_open_settings_handler))
        .route_layer(middleware::from_fn_with_state(
            state.clone(),
            require_control_auth,
        ));

    let app = Router::new()
        .route("/", get(serve_html))
        .route("/localdesk.html", get(serve_html))
        .route("/icon.svg", get(serve_icon))
        .route("/icon-maskable.svg", get(serve_icon_maskable))
        .route("/pwa-192x192.png", get(serve_pwa_192))
        .route("/pwa-512x512.png", get(serve_pwa_512))
        .route("/pwa-maskable-512x512.png", get(serve_pwa_maskable_512))
        .route("/apple-touch-icon.png", get(serve_apple_touch_icon))
        .route("/manifest.json", get(serve_manifest))
        .route("/sw.js", get(serve_sw))
        .route("/robots.txt", get(serve_robots))
        .route("/api/health", get(health_handler))
        .route("/api/session-info", get(session_info_handler))
        .route("/api/export/html", get(export_html_handler))
        .route("/api/bluetooth/status", get(bluetooth::bluetooth_status_handler))
        .route("/api/smartview/status", get(adb::smartview_status_handler))
        .route("/api/adb/status", get(adb::adb_status_handler))
        .route("/ws", get(ws_relay::ws_handler))
        .route("/ws-adb", get(adb::ws_adb_handler))
        .merge(protected_routes)
        .with_state(state)
        .layer(middleware::from_fn(security_headers_middleware));

    let addr = SocketAddr::from(([0, 0, 0, 0], 3000));
    println!("LocalDesk Rust server listening on http://0.0.0.0:3000");

    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .expect("Failed to bind port 3000");
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .await
    .expect("Server error");
}

async fn serve_html() -> Html<&'static str> {
    Html(INDEX_HTML)
}

async fn export_html_handler() -> impl IntoResponse {
    (
        [
            (header::CONTENT_TYPE, "text/html; charset=utf-8"),
            (header::CONTENT_DISPOSITION, "attachment; filename=\"localdesk.html\""),
        ],
        INDEX_HTML,
    )
}

async fn serve_icon() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "image/svg+xml; charset=utf-8")],
        ICON_SVG,
    )
}

async fn serve_icon_maskable() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "image/svg+xml; charset=utf-8")],
        ICON_MASKABLE_SVG,
    )
}

async fn serve_pwa_192() -> impl IntoResponse {
    ([(header::CONTENT_TYPE, "image/png")], PWA_192_PNG)
}

async fn serve_pwa_512() -> impl IntoResponse {
    ([(header::CONTENT_TYPE, "image/png")], PWA_512_PNG)
}

async fn serve_pwa_maskable_512() -> impl IntoResponse {
    ([(header::CONTENT_TYPE, "image/png")], PWA_MASKABLE_512_PNG)
}

async fn serve_apple_touch_icon() -> impl IntoResponse {
    ([(header::CONTENT_TYPE, "image/png")], APPLE_TOUCH_ICON_PNG)
}

async fn serve_manifest() -> impl IntoResponse {
    (
        [
            (header::CONTENT_TYPE, "application/manifest+json; charset=utf-8"),
            (header::CACHE_CONTROL, "no-cache"),
        ],
        MANIFEST_JSON,
    )
}

async fn serve_sw() -> impl IntoResponse {
    (
        [
            (header::CONTENT_TYPE, "application/javascript; charset=utf-8"),
            (HeaderName::from_static("service-worker-allowed"), "/"),
            (header::CACHE_CONTROL, "no-cache, no-store, must-revalidate"),
        ],
        SW_JS,
    )
}

async fn serve_robots() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/plain; charset=utf-8")],
        ROBOTS_TXT,
    )
}

async fn health_handler(State(relay): State<RelayState>) -> impl IntoResponse {
    let count = relay.rooms.read().await.len();
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    Json(json!({ "ok": true, "engine": "rust-axum", "rooms": count, "timestamp": ts }))
}

async fn session_info_handler(
    State(control_token): State<ControlToken>,
    ConnectInfo(remote_addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> impl IntoResponse {
    let host = headers
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("localhost:3000");
    let proto = headers
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("http");
    let detected_url = format!("{proto}://{host}");
    let app_url = std::env::var("APP_URL").unwrap_or_else(|_| detected_url.clone());
    let lan_urls = bluetooth::list_lan_urls(proto, 3000);
    let bt_net = bluetooth::detect_bluetooth_network(proto, 3000);

    let trusted = is_trusted_host_request(&headers, Some(remote_addr.ip()));
    if trusted {
        Json(json!({
            "appUrl": app_url,
            "detectedUrl": detected_url,
            "lanUrls": lan_urls,
            "btPanUrls": bt_net.bt_pan_urls,
            "btPanActive": bt_net.bt_pan_active,
            "controlToken": control_token.as_str(),
        }))
    } else {
        Json(json!({
            "appUrl": app_url,
            "detectedUrl": detected_url,
            "lanUrls": lan_urls,
            "btPanUrls": bt_net.bt_pan_urls,
            "btPanActive": bt_net.bt_pan_active,
        }))
    }
}
