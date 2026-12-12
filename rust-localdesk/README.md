# LocalDesk (Rust + Standalone HTML5)

Self-contained Rust (`axum` + `tokio`) server and pure single-file HTML5 client (`../public/localdesk.html`) for LocalDesk:

- **End-to-End Encrypted Signaling & P2P Relay (`/ws`)**: Room pairing, WebRTC offer/answer/ICE relay, ECDH P-256 + AES-256-GCM envelopes.
- **Zero-IP Bluetooth Discovery & Mirroring (`/api/bluetooth/*`)**: Detects Bluetooth PAN tethering interfaces (`bnep*`, `pan*`, `192.168.44.*`, `172.20.10.*`), OS paired Bluetooth devices (`bluetoothctl`, `system_profiler`, `Get-PnpDevice`), and connects ADB over Bluetooth automatically.
- **Android ADB QR Pairing & Live Stream (`/api/adb/*`, `/ws-adb`)**: Parses `WIFI:T:ADB;S:...;P:...;;` QR payloads, resolves mDNS services, streams live H.264/MJPEG frames via `adb` + `ffmpeg`, and injects touch/swipe/keyboard events.
- **Embedded Pure HTML5 UI**: `../public/localdesk.html` is compiled directly into the Rust binary with `include_str!`.

## Build & Run

```bash
cd rust-localdesk
cargo run --release
```

Then open `http://localhost:3000` on your laptop and scan the QR code or connect via Bluetooth from your phone.
