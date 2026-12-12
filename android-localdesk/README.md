# LocalDesk Native Android Companion

Native Android Kotlin project solving Android browser restrictions:
- **OS-wide screen capture** using `MediaProjection` + `VirtualDisplay` + `ImageReader` (no `getDisplayMedia` browser error).
- **OS-wide real touch & gesture injection** across every app using `AccessibilityService.dispatchGesture()`.
- **Persistent foreground notification** (`LocalDesk is sharing your screen`) with an immediate **Stop Sharing** action whenever data/screen sharing is active.
- **Anti-scam safety dialog** before starting `MediaProjection` screen capture.
- **Bluetooth & QR pairing** compatibility with LocalDesk Desktop (Node/React, Pure HTML5, or Rust Server).

## Build & Install

1. Open the `android-localdesk/` folder in **Android Studio** (or extract from `localdesk-android-bundle.sh`).
2. Sync Gradle and connect your Android phone via USB (or build an APK via **Build → Build APK(s)**).
3. On Android:
   - Enter your laptop's LocalDesk server URL (for example `ws://192.168.1.15:3000/ws-adb` or Bluetooth PAN IP `ws://192.168.44.1:3000/ws-adb`) and Pairing Code, or scan the QR code.
   - Enable **LocalDesk Remote Touch** in **Settings → Accessibility** for OS-wide tap, swipe, Back, and Home injection.
   - Tap **Start Full Screen Mirror**, review the scam alert, and allow Android's `MediaProjection` prompt.
