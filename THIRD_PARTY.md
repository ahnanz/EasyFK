# EasyFK credits and third-party licenses

EasyFK is created by **NanzLab** and is licensed as a whole under **GNU GPL-3.0-or-later**. The full license is in [`LICENSE`](LICENSE) and is bundled in the Android app as `licenses/GPL-3.0.txt`.

This inventory covers the project source and direct runtime/build dependencies. `package-lock.json` records exact JavaScript package versions; Rust dependency manifests record requested versions, and Cargo lockfiles generated for Android builds should be retained with release sources. Transitive components keep their own copyright and license notices; regenerate and review a complete dependency notice bundle whenever dependencies or versions change.

## Hardware-protocol attribution

- **Mikalai Kaliaha / OpenFlydigi** — Vader 5 Pro USB-HID identity framing and firmware field layouts referenced for the read-only identification path; see `src/flydigi.rs`. The implementation here is a Rust reimplementation, not a bundled copy. OpenFlydigi source is MIT-licensed and its protocol research docs are CC0-1.0. Project: [github.com/mkaliaha/openflydigi](https://github.com/mkaliaha/openflydigi). Copyright notice: [`NOTICE-openflydigi.txt`](public/licenses/NOTICE-openflydigi.txt).
- **operaodev / GoLinker** — MIT-licensed reference implementation used to decode and patch the X20 Pro turbo 0xB4 record (HostMenu kind-4 button/Auto lists, mode bitmasks, and shared 1–30 Hz speed). Repository: [github.com/operaodev/golinker](https://github.com/operaodev/golinker), MIT.
- **Amjad AAYD / Voltgeist** — upstream EasySMX KeyLinker packet framing and LT165 screen-transfer protocol research used as a reference for the Rust implementation, plus the X20 Pro product artwork bundled in this app: `public/controllers/x20_pro/front-full.webp`, `rear-full.webp`, `wallpaper.webp`, and the white-finish front/rear images under `finishes/white/` (from upstream `public/controllers/x20_pro/`). Upstream project: [github.com/AmjadAAYD/Voltgeist](https://github.com/AmjadAAYD/Voltgeist), GPL-3.0-or-later. EasyFK does not include Voltgeist's desktop UI or its other-controller implementations.
- **Mike Wakerly and contributors / usb-serial-for-android** — Android USB serial driver-protocol lineage used by the Rust `android-usb-serial` dependency through tauri-plugin-serialplugin; MIT. See the bundled [`NOTICE-android-usb-serial.txt`](public/licenses/NOTICE-android-usb-serial.txt).
- **EasySMX** — EasySMX and X20 Pro are product/trademark references identifying the compatible hardware. NanzLab is independent and not affiliated with or endorsed by EasySMX.

## Direct Rust and native dependencies

| Component | Purpose | License / attribution |
| --- | --- | --- |
| [Tauri](https://github.com/tauri-apps/tauri) and `tauri-build` | App shell, Android packaging, and build integration | Apache-2.0 OR MIT; Tauri contributors |
| [tauri-plugin-blec](https://github.com/MnlPhlp/tauri-plugin-blec) | BLE scanning/GATT transport and Android BLE backend | MIT OR Apache-2.0; MnlPhlp and contributors |
| [tauri-plugin-serialplugin 4.0.0](https://github.com/s00d/tauri-plugin-serialplugin) | USB-host serial API and Android USB permission/driver bridge | Apache-2.0 OR MIT; s00d and contributors |
| `android-usb-serial` 0.1.8 (included by serialplugin) | Rust Android USB serial drivers | Apache-2.0 OR MIT; includes MIT-derived driver protocol work |
| `serde` | Rust data serialization | Apache-2.0 OR MIT |
| `tokio` | Async runtime primitives | MIT |
| `uuid` | BLE service and characteristic UUID parsing | Apache-2.0 OR MIT |

## Direct web dependencies

| Component | Purpose | License |
| --- | --- | --- |
| [React](https://github.com/facebook/react) and React DOM | Android WebView interface | MIT; Meta and React contributors |
| [@tauri-apps/api](https://github.com/tauri-apps/tauri) | Frontend-to-Rust IPC | Apache-2.0 OR MIT; Tauri contributors |
| [Vite](https://github.com/vitejs/vite) and `@vitejs/plugin-react` | Frontend bundling and development | MIT |
| [TypeScript](https://github.com/microsoft/TypeScript) | Frontend type checking | Apache-2.0; Microsoft and contributors |
| [@tauri-apps/cli](https://github.com/tauri-apps/tauri) | Tauri development/build CLI | Apache-2.0 OR MIT; Tauri contributors |
| `@types/react` and `@types/react-dom` | React TypeScript declarations | MIT; DefinitelyTyped contributors |

## App distribution notices

The app bundles GPL-3.0, Apache-2.0, MIT, and MPL-2.0 license texts under `licenses/`, plus the project notice, this inventory, and the USB serial protocol notice. The Device → About & Legal section links to these documents. This direct-dependency summary is not a substitute for preserving the copyright/license notices of transitive components in release packages; review the resolved package metadata and upstream notices for each release.
