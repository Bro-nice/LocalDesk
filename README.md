# LocalDesk

**Your devices. One seamless workspace.**

LocalDesk connects your phone and computer through a secure, wireless connection, bringing screen mirroring, remote control, clipboard synchronization, call handling, notifications, and file transfers into one unified experience. Designed for convenience, privacy, and seamless cross-device interaction, LocalDesk helps your devices work together without relying on constant cloud connectivity.

## Features

-  **Screen Mirroring:** Low-latency wireless screen mirroring with remote control.
-  **End-to-End Encryption:** Secure communication using AES-GCM encryption and HKDF-SHA-256 key derivation.
-  **File Transfer:** Transfer files and folders directly between paired devices, with SHA-256 integrity verification.
-  **Clipboard Sync:** Share text and screenshots between devices.
-  **Link Handoff:** Send links between devices and open them with one tap.
-  **Call Management:** Handle calls and send quick SMS replies from your desktop.
-  **Notification Sync:** Receive phone notifications on your computer.
-  **Offline-First:** Queue file transfers locally when a connection is unavailable.
-  **Easy Installation:** Install as a Progressive Web App (PWA).

## Supported Platforms

- Windows
- macOS
- Linux
- Android
- iOS / iPadOS

## Tech Stack

- **Frontend:** React 19, TypeScript, Vite
- **Styling:** Tailwind CSS 4
- **Backend:** Node.js, Express
- **Native Components:** Rust and Android
- **Communication:** WebRTC, WebSockets
- **Security:** AES-GCM, HKDF-SHA-256, SHA-256
- **Icons & Animations:** Lucide React, Motion

## Getting Started

### Prerequisites

- Node.js
- npm or Bun
- Git

### Installation

```bash
git clone https://github.com/Bro-nice/LocalDesk.git
cd LocalDesk
npm install
```

### Environment Configuration

Create a `.env` file using the provided example:

```bash
cp .env.example .env
```

Configure the available environment variables:

```env
GEMINI_API_KEY=your_gemini_api_key
APP_URL=http://localhost:3000

# Optional: Local HTTPS/WSS certificates
LOCALDESK_TLS_CERT=
LOCALDESK_TLS_KEY=
```

### Run Locally

```bash
npm run dev
```

### Build for Production

```bash
npm run lint
npm run build
```

## Project Structure

```text
LocalDesk/
├── android-localdesk/    # Android application
├── rust-localdesk/       # Rust native components
├── src/                  # Main frontend application
├── public/               # Static assets
├── .github/workflows/    # GitHub Actions automation
├── server.ts             # Backend server
├── package.json          # Dependencies and scripts
├── vite.config.ts        # Vite configuration
├── tsconfig.json         # TypeScript configuration
└── README.md
```

## Available Commands

| Command | Description |
|---|---|
| `npm install` | Install dependencies |
| `npm run dev` | Start development server |
| `npm run build` | Build production frontend |
| `npm run preview` | Preview production build |
| `npm run lint` | Run TypeScript type checking |
| `npm run clean` | Remove build artifacts |

## Native Builds & Releases

LocalDesk includes GitHub Actions automation for native builds and releases.

Pushing a version tag beginning with `v` triggers the configured release workflow:

```bash
git tag v1.0.0
git push origin v1.0.0
```

The workflow builds the web application, Android APK, and desktop binaries for supported platforms, then publishes the release artifacts on GitHub.

## Contributing

Contributions, suggestions, and bug reports are welcome!

1. Fork the repository.
2. Create a feature branch.
3. Make your changes.
4. Run `npm run lint` and `npm run build`.
5. Submit a pull request.

## License

See the repository's license information before using, modifying, or redistributing this project.

---

**Created by [Aarogya Parajuli](https://github.com/Bro-nice).**

*One connection. All your devices.*
