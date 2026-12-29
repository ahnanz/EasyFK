# Install EasyFK Android APK

Use the corrected signed ARM64 APK:

`EasyFK-0.4.0-arm64-signed.apk`

## Verification

- Package: `com.nanzlab.easyfk`
- Version: `0.4.0 (4000)`
- Minimum Android: API 26 / Android 8.0
- Target Android: API 37 / Android 17
- Architecture: ARM64 (`arm64-v8a`)
- Signature: NanzLab EasyFK release keystore
- Signature schemes: APK Signature Scheme v2 and v3 verified
- Native library: stored uncompressed and 4096-byte page-aligned for `extractNativeLibs=false`
- SHA-256: `ec697240b60ef0c6ef58d3b61a633e530384433755904f3a25d01c8d6ad6fd46`
- Rebuilt interface: dark obsidian theme, frosted top bar with the X20 Pro | Vader 5 switcher and an Online/Offline pill, a fixed 5-tab bottom dock (Home, Studio, Live, Display, Device), a tabbed Studio that keeps your draft while you move around, an inline stick-curve editor, and a stick-radar live test. The backend commands, USB/BLE bridges, and safety confirmations are unchanged.
- Signing: this rebuilt 0.4.0 APK is signed with a new NanzLab EasyFK release key (the previous keystore was not in the repository). If you installed the earlier 0.4.0 build, uninstall EasyFK once before installing this APK.
- Includes the Studio build: BLE configuration read/write with per-section read-back verification (buttons, curves, vibration, RGB, M1–M6 macros), plus the live macro recorder, the Live button test (per-press ms timings), phone-local profiles with JSON export/import, Eco/defaults draft presets, and the idle auto-shutdown setting. The Overview now uses the Voltgeist X20 Pro artwork (front/rear, black/white finishes) and a new EasyFK logo. The Overview battery reading now also uses the controller's KeyLinker power reply (four-step level 1–4 and charging; the pad reports steps, not an exact percentage) when the standard BLE battery service is not exposed. Physical-device behaviour is still unverified — supervise the first apply.
- Flydigi Vader 5 Pro: experimental USB-C cable / 2.4 GHz receiver support. The Vader tab can identify the controller, show all-chip firmware, download a legacy-profile JSON backup, and check Flydigi’s latest Main firmware. Vader settings editing and firmware flashing are not enabled in this build.

## Install from the phone

1. Copy `EasyFK-0.4.0-arm64-signed.apk` to the Android phone.
2. Open it in the phone's Files app.
3. Allow installation from that app if Android asks.
4. Tap Install. The app is `EasyFK` by NanzLab.

## Install with a connected phone (ADB)

1. Enable Developer options and USB debugging on the Android phone.
2. Connect the phone by USB and authorize the computer.
3. From this project directory, run:

```sh
/root/Android/Sdk/platform-tools/adb install -r EasyFK-0.4.0-arm64-signed.apk
```

4. Open `EasyFK` from the launcher.

If Android reports a signature mismatch with an older EasyFK build, uninstall only that old EasyFK package first:

```sh
/root/Android/Sdk/platform-tools/adb uninstall com.nanzlab.easyfk
/root/Android/Sdk/platform-tools/adb install EasyFK-0.4.0-arm64-signed.apk
```

## Physical hardware testing

Bluetooth identity testing:

1. Keep the controller disconnected from USB.
2. Open EasyFK and allow Nearby Devices/Bluetooth permissions.
3. Select Connect and verify that only EasySMX X20 Pro is accepted. The Overview battery card should show either an exact percentage (standard BLE battery service) or a level such as `3/4`, with “Charging” while plugged in — the pad’s own power reply is a four-step gauge, so `3/4` is expected there instead of a percentage.
4. Open Studio and tap “Read from controller” to load the current settings.
5. For the first write test, change one section only (for example one button or RGB brightness), tap “Apply to controller”, confirm, and check the verified read-back report before changing more.

Live macro recording:

1. In Android Bluetooth settings, pair the X20 Pro to this phone as a Bluetooth gamepad and turn it on (this is separate from EasyFK’s own Connect button).
2. Open EasyFK → Studio → Macros, pick a slot (M1–M6), and tap “Record my presses”.
3. Play your sequence on the physical controller — buttons, triggers and stick directions are captured live with their timing; letting go of everything records a pause.
4. Tap “Stop recording”, check/edit the steps, then Apply to controller as usual. Untick nothing: use the “Append to existing steps” checkbox only if you want to keep the current steps and add to them.

LCD artwork transfer is **EXPERIMENTAL**:

1. Do not connect it for initial BLE testing.
2. Power off the controller and enter the documented white-flash mode.
3. Connect USB OTG only after reviewing the final confirmation.
4. Approve Android's USB permission prompt.
5. Do not disconnect during transfer.
6. Report the exact chip/flash ID and any transfer error before retrying.
