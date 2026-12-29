# EasyFK for Android

**Flydigi Vader 5 Pro support is experimental. I haven’t tested it on a physical Vader 5 Pro.**

[Download EasyFK 0.5.0 for ARM64](https://github.com/ahnanz/EasyFK/releases/download/v0.5.0/EasyFK-0.5.0-arm64-signed.apk) · [Installation and upgrade instructions](INSTALL.md)

**EasyFK by NanzLab** is an independent Android companion for the **EasySMX X20 Pro**, with early USB-HID identification and firmware checking for the **Flydigi Vader 5 Pro**.

- **Bluetooth Low Energy** is used for controller discovery, identity verification, and controller settings.
- **USB-C OTG** is used for front LCD artwork transfer through the controller's LT165 white-flash serial interface.
- Protocol, image packing, identity checks, serial framing, flash safety checks, and CRC verification are implemented in Rust. The responsive Tauri WebView interface is React/TypeScript; Android BLE and USB host transport use mobile plugins.
- Target: Android 17 (API 37); minimum SDK: API 26.

EasyFK is not affiliated with or endorsed by EasySMX or Voltgeist. It does not update controller firmware.

## Current implementation status

- Flydigi Vader 5 Pro (VID:PID `37D7:2401`): Android USB-HID enumeration and permission over cable/receiver, vendor configuration-interface parsing, read-only identity/battery/all-chip firmware detection for legacy 7.1 and GPA6 7.2, and a read-only Flydigi Main-firmware catalog check. Settings/profile reads and writes are still being added. Firmware downloads are shown only from the trusted Flydigi CDN; flashing is gated pending the validated multi-chip update/recovery workflow. Unknown firmware/protocol stays read-only.
- Rust KeyLinker packet framing, CRC-8, scrambling, X20 Pro VID/PID verification, and a conservative configuration-opcode guard.
- BLE permission flow, service scan, identity request, battery read (exact percentage from the standard BLE battery service when exposed, plus the verified KeyLinker power query: four-step level 1–4 and charging — the pad reports steps, not an exact percentage), and disconnect handling.
- Studio configuration over BLE with safe read → diff → write → read-back verification for button assignments, stick/trigger curves, vibration ceilings, RGB lighting (24-byte record patched in place), and M1–M6 macros. Every write chunk requires the KeyLinker ACK (`02 DF AA`); every written section is re-read and compared before success is reported. Turbo is not written over BLE in this build, and empty macro slots are left untouched rather than cleared. Macros can also be captured live: the Android activity forwards paired-gamepad key/stick events into the Studio recorder (with a WebView Gamepad API fallback), which turns held combinations and gaps into timed steps.
- Android USB-host enumeration restricted to the X20 Pro white-flash USB identity (`EEEF:268A`).
- **EXPERIMENTAL — not hardware-verified:** still and animated LCD path with 160 × 80 packing, X20 Pro LT165 handshake, supported NOR flash allowlist, fixed screen-region writes, explicit confirmation, acknowledgements, and per-region CRC read-back.
- In 0.5.0, Device offers four saved themes. Live accepts Android gamepad input without a Studio connection. Show ms controls timing for individual events.
- In Display, drag or pinch the preview to frame artwork and tap Rotate to turn it 90°. GIFs animate in the editor. Upload prepares up to 122 frames with a uniform delay for the LT165 display.
- Once uses a zero loop interval. Hold to loop uses a positive interval. Studio preserves the steps you enter exactly, including explicit pauses, and does not add a trailing release step.
- Rebuilt interface (0.4.0): dark obsidian theme, frosted top bar with the X20 Pro | Vader 5 switcher and connection pill, fixed 5-tab bottom dock (Home, Studio, Live, Display, Device), and tabbed Studio with persistent draft state. The Overview keeps the Voltgeist X20 Pro artwork (front/rear views, black/white finishes); all views keep explanatory “What this does” disclosures for user actions.
- Live test with a stick radar and per-press ms timings, plus an inline stick-curve editor in Studio.
- Live button test: logs every physical press/release from the paired gamepad with millisecond timestamps and hold durations (toggleable), held-button chips, and stick-axis readouts; nothing is written to the controller.
- Studio extras: idle auto-shutdown (1–30 min or never) inside the verified Vibration write, phone-local named profiles, JSON export/import, and Eco/defaults draft presets.
- Step-by-step [Android LCD transfer guide](docs/SCREEN_TRANSFER_GUIDE.md), including white-flash entry, OTG setup, upload, and troubleshooting.

**Hardware testing is incomplete.** Check macro behavior on your controller after applying changes.

## Screen artwork: USB-C OTG

The display transfer is separate from Bluetooth settings. The X20 Pro must be powered off, then connected to an Android phone acting as USB host while holding **M** until the screen turns white. The app filters for `VID:PID EEEF:268A`, verifies the screen chip and flash ID, writes only the artwork/metadata regions, and reports success only after matching CRC read-back. The Android transfer guide explains the full process and its limits.

Use a data-capable cable and an OTG-capable phone. Do not disconnect the cable during a transfer. The app cannot read and show the controller's existing LCD pixels.

## Safety boundaries

- Only accept a BLE controller that identifies exactly as EasySMX X20 Pro (`VID:PID 0x1020:0x2006`).
- BLE configuration writes require a verified X20 Pro identity in the same session, a 1–15 byte chunk behind the safe-write guard (`0x31`–`0x37`), the controller ACK for every chunk, and an exact read-back comparison. A mismatch stops the apply and is reported instead of success.
- USB screen writes require exact USB identity `EEEF:268A`, the X20 Pro LT165 chip handshake, and an allowlisted flash ID.
- Screen writes are limited to the documented image and metadata regions. Transfer results are not reported as successful unless both regions pass controller CRC verification.
- KeyLinker firmware/bootloader mode (`0x1D`) and unknown configuration opcodes are blocked through the generic write/config paths. The single exception is the read-only battery power query: `0x1D` with the exact `[0x02, 0xDF, 0xAB]` payload, always followed by `0x1E` NormalMode — every other `0x1D` payload stays blocked. Screen art transfer is not a firmware updater.
- Vader 5 Pro firmware checks send only the reported DeviceType and current Main firmware version to Flydigi's official catalog; no serial/UID or profile data is sent. Firmware flashing remains disabled until the full multi-chip update order, image validation, USB loader transition, read-back, and recovery path are validated on hardware.

## Build requirements

- JDK 21
- Android Studio with Android SDK Platform 37, Android SDK Build Tools, and Android NDK installed from SDK Manager
- Rust stable with `aarch64-linux-android` installed
- Node.js 22+ and npm

Android SDK command-line tools, API 37 platform/build tools, NDK 27.2, and CMake are installed under `/root/Android/Sdk`; `ANDROID_HOME`, `ANDROID_SDK_ROOT`, `NDK_HOME`, and `JAVA_HOME` are configured in the root shell profiles. The host is ARM64 while Google's NDK binaries are x86_64, so an ARM64-host compiler overlay is installed alongside the original NDK. Tauri generated the Android project with `compileSdk = 37` and `targetSdk = 37`. The Android Rust library cross-compiles and the release APK is assembled from Gradle intermediates (stored, page-aligned native library and `resources.arsc`), zipaligned, and signed — see `INSTALL.md`.

```sh
npm install
npx tauri android dev
npx tauri android build --apk
```

Install the debug APK on Android 17 and verify the BLE path and the separate USB-C OTG white-flash path with a real X20 Pro. Check Android Studio Logcat if scanning, USB permissions, GATT, serial handshaking, or CRC validation fails.

## Checks available here

```sh
cargo test
cargo fmt -- --check
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
npm run build
```

The Rust protocol/encoder tests (29) and frontend production build pass, and the Android Rust library cross-compiles for `aarch64-linux-android`. The signed APK in `INSTALL.md` verifies with `apksigner` (v2/v3) and `zipalign`; physical-device BLE/USB transfers remain unverified.

## Credits and licensing

EasyFK is by **NanzLab** and is licensed under **GNU GPL-3.0-or-later**; see [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE). Direct dependency and protocol credits are in [`THIRD_PARTY.md`](THIRD_PARTY.md). In brief:

- **Amjad AAYD / Voltgeist** — upstream EasySMX KeyLinker and LT165 protocol work, GPL-3.0-or-later.
- **MnlPhlp** — `tauri-plugin-blec`, MIT OR Apache-2.0.
- **s00d** — `tauri-plugin-serialplugin` 4.0.0 and `android-usb-serial`, Apache-2.0 OR MIT; the USB driver includes MIT-derived protocol work.
- **Tauri contributors** — Tauri, Apache-2.0 OR MIT.
- **Meta and React contributors** — React and React DOM, MIT.
- **Evan You and Vite contributors** — Vite, MIT.
- **Microsoft and TypeScript contributors** — TypeScript, Apache-2.0.

NanzLab is an independent project. EasySMX, X20 Pro, Voltgeist, and other product/project marks belong to their respective owners; no endorsement is implied. The program is provided without warranty under the GPL.
