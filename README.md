# LocalDesk

Direct device-to-device wireless phone mirroring, keyboard and trackpad control, encrypted clipboard sync, call & notification handling, and offline-first file transfer across Windows, macOS, Linux, Android, and iOS.

## Features

- **Direct Screen Mirroring & Remote Control**: Low-latency WebRTC mirroring with automatic relay fallback and Smart View support.
- **End-to-End Encryption**: Session keys derived with HKDF-SHA-256 and authenticated AES-GCM encryption with strict origin and pairing verification.
- **Local File Drop**: Instant encrypted file and folder transfers with SHA-256 verification and offline IndexedDB queuing.
- **Clipboard & URL Handoff**: Two-way text and screenshot sync plus one-tap link opening on paired devices.
- **Calls & Alerts**: Answer, decline, dial, or send quick SMS replies from your desktop alongside notification mirroring.
- **One-Tap Install (PWA)**: Install cleanly on Android, iPhone/iPad, Windows, macOS, and Linux with no manual file selection.

## Development

```bash
npm install
npm run dev
```

Verify types and build:

```bash
npm run lint
npm run build
```

## Native Builds & Releases

Pushing a version tag (`v*`) triggers GitHub Actions to type-check and build the web app, compile the Android APK, build native desktop binaries for Windows, macOS, and Linux, and publish a GitHub Release with all artifacts attached.
