# X20 Pro LCD artwork transfer on Android — EXPERIMENTAL

> **EXPERIMENTAL:** LCD artwork transfer has not yet been verified on physical Android hardware and an X20 Pro. Protocol checks passing in tests do not guarantee safe or successful operation on a controller. Use only with the EasySMX X20 Pro, maintain a stable connection, and stop if the device behaves unexpectedly.

This guide covers the EasySMX X20 Pro front display only. Controller settings continue to use Bluetooth Low Energy; **LCD artwork transfer uses USB-C OTG** because the X20 Pro enters a separate LT165 white-flash USB serial mode for screen writes.

> **Build status:** The Android SDK/NDK are installed and the generated project targets API 37. The Android Rust library cross-compiles, but APK packaging is still being validated. LCD transfer remains unverified on a physical Android 17 phone and X20 Pro.

## What the transfer does

The app converts one still image to the X20 Pro's 160 × 80 RGB565 screen format, connects to the controller's white-flash USB serial interface, confirms the LT165 chip and supported flash ID, writes the screen asset and its metadata, then asks the controller to verify both regions with CRC. It does **not** update controller firmware or change button, curve, RGB, or vibration settings. The app cannot read back and display the pixels already on the controller; it verifies the newly written data by CRC.

> Do not unplug the phone, OTG adapter, or controller while the transfer is running. Use a data-capable cable and make sure the phone supports USB host / OTG mode.

## Before you start

- An Android phone with USB host / OTG support.
- A USB-C OTG adapter (or a USB-C host cable) and a **data** cable that fits the controller.
- The EasySMX X20 Pro.
- An image in PNG, JPEG, or WebP format. The current mobile uploader transfers a still frame, not an animated GIF.

## Enter white-flash mode

1. Disconnect the X20 Pro from its receiver or another USB host and power it off.
2. Connect the OTG adapter to the Android phone so the phone is acting as the USB host.
3. Press and hold the X20 Pro's **M** button.
4. While continuing to hold **M**, connect the controller to the phone with the USB data cable.
5. Keep holding M until the controller's display turns white, then release the button. The white display indicates its screen-transfer interface is ready.

If the display does not turn white, power the controller off and repeat the sequence. Check that the cable carries data, the adapter is OTG/host-capable, and the controller is plugged into the phone rather than a charger or receiver.

## Transfer artwork

1. Open **EasyFK** and choose **Display**.
2. Tap **Choose image** and select a PNG, JPEG, or WebP. This prepares a local 160 × 80 preview; it does not transfer anything yet.
3. Choose an image fit:
   - **Fill screen · crop edges** scales until all display pixels are covered and crops the excess.
   - **Fit whole image · letterbox** keeps the full image and fills unused display area with a dark background.
4. Tap **Find X20 Pro USB device**. The app lists only the X20 Pro white-flash USB identity (`VID:PID EEEF:268A`).
5. Select the listed interface if more than one appears. On first access Android may show a USB permission prompt; approve it for this app.
6. Tap **Prepare screen upload**. Review the confirmation: the app will write the screen asset and metadata, not firmware.
7. Check the confirmation box that you have the X20 Pro in white-flash mode and will keep it connected. Tap **Write screen artwork**.
8. Leave the cable connected and keep the app open while it writes and verifies the flash CRC. Wait for **Screen artwork verified** before disconnecting.
9. After success, unplug the USB cable to reboot the display and show the new artwork. The USB connection is only used for the transfer; the controller can then return to its normal use.

## What each Display control does

| Control | What it does |
| --- | --- |
| **Choose image** | Loads one local still image and prepares a 160 × 80 preview. It does not write to the controller. |
| **Image fit** | Chooses whether the preview/upload crops to fill the screen or keeps the whole image with letterboxing. |
| **Find X20 Pro USB device** | Scans attached USB serial devices and filters for `EEEF:268A`. It does not write to any device. |
| **X20 Pro screen interface** | Selects the exact USB path that the app re-checks before opening. Android asks for permission when the upload opens that device. |
| **Prepare screen upload** | Opens the final confirmation. No flash write happens at this step. |
| **Confirmation checkbox** | Confirms that the controller is in white-flash mode and will remain connected during writing. |
| **Write screen artwork** | Sends the asset and metadata after chip and flash checks; reports success only after CRC read-back matches. |
| **Cancel** | Closes the confirmation without writing. |

## Troubleshooting

### No X20 Pro USB device found

- Confirm the phone supports USB OTG and is the host (some phones show an OTG notification or setting).
- Try another USB-C adapter and a known data cable; charge-only cables cannot enumerate the controller.
- Repeat the white-flash steps and wait for the screen to turn white.
- Disconnect other USB serial accessories, then tap **Find X20 Pro USB device** again.

### Android did not show a permission prompt

Tap **Find X20 Pro USB device** again and start **Prepare screen upload**. Android requests access when the app opens the selected device. If access was previously denied, unplug/replug the controller and accept the system prompt; if Android offers no prompt, review the app's USB/device access settings.

### Handshake or flash check failed

No artwork is reported as successful unless the X20 Pro chip and an allowlisted flash ID are identified and CRC read-back matches. Check the white display and cable, reconnect, re-enter white-flash mode, scan again, and retry. Do not try another controller or select an unrelated serial device. If the device repeatedly fails, save the error text and stop retries until it is reviewed.

### Transfer stopped or the cable was disconnected

The app closes the serial port when it can and does not report success. Re-enter white-flash mode and retry with a stable OTG connection. After a successful retry, unplug the cable to restart the display.

## Current limitations

- Android USB host support, white-flash entry, and the serial handshake still require verification on a real Android 17 phone and X20 Pro.
- Only still artwork is exposed in the current screen; animated artwork is a later milestone.
- The transfer is specific to the X20 Pro's `EEEF:268A` LT165 interface and does not support firmware updates or other controller models.
