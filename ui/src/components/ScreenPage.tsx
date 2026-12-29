import { useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Disclosure, ErrorPanel, ModalSheet, SegmentedControl } from "./ui";
import { CheckIcon, PlusIcon, RefreshIcon } from "./Icons";

type ScreenUsbDevice = { path: string; vendorId: number; productId: number; productName: string | null };
type ScreenUploadReport = { ok: boolean; path: string; chipMagic: string; flashId: string; bytesUploaded: number; crcVerified: boolean; message: string };

export default function ScreenPage() {
  const [rgba, setRgba] = useState<number[] | null>(null);
  const [previewUrl, setPreviewUrl] = useState("");
  const [sourceFile, setSourceFile] = useState<File | null>(null);
  const [fit, setFit] = useState<"cover" | "contain">("cover");
  const [devices, setDevices] = useState<ScreenUsbDevice[]>([]);
  const [selectedPath, setSelectedPath] = useState("");
  const [scanning, setScanning] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState("");
  const [report, setReport] = useState<ScreenUploadReport | null>(null);
  const loadSeqRef = useRef(0);

  async function scanUsb() {
    setScanning(true);
    setError("");
    setReport(null);
    try {
      const found = await invoke<ScreenUsbDevice[]>("list_screen_usb_devices");
      setDevices(found);
      setSelectedPath((current) => found.some((device) => device.path === current) ? current : found[0]?.path ?? "");
      if (found.length === 0) setError("No X20 Pro white-flash USB device found. Connect a data-capable USB-C OTG adapter, then put the controller into white-flash mode.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      setDevices([]);
      setSelectedPath("");
    } finally {
      setScanning(false);
    }
  }

  async function loadArtwork(file?: File, fitMode: "cover" | "contain" = fit) {
    const seq = ++loadSeqRef.current;
    setError("");
    setReport(null);
    setRgba(null);
    setPreviewUrl("");
    setSourceFile(file ?? null);
    if (!file) return;
    if (file.size > 20 * 1024 * 1024) {
      setError("Choose an image smaller than 20 MB.");
      return;
    }
    // Decode the picked file directly. (A blob: object URL silently fails to
    // load in this WebView, which left the preview empty.)
    let drawable: ImageBitmap | HTMLImageElement | null = null;
    try {
      if ("createImageBitmap" in window) {
        try { drawable = await createImageBitmap(file); } catch { drawable = null; }
      }
      if (!drawable) {
        drawable = await new Promise<HTMLImageElement>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => {
            const image = new Image();
            image.onload = () => resolve(image);
            image.onerror = () => reject(new Error("decode failed"));
            image.src = String(reader.result);
          };
          reader.onerror = () => reject(new Error("read failed"));
          reader.readAsDataURL(file);
        });
      }
    } catch {
      if (seq !== loadSeqRef.current) return;
      setError("That image could not be decoded. Try a PNG, JPEG, or WebP file. HEIC/HEIF photos from some cameras aren’t supported by the in-app preview — convert that photo to JPEG first, then choose it again.");
      return;
    }
    if (seq !== loadSeqRef.current) { if (drawable && "close" in drawable) drawable.close(); return; }
    const canvas = document.createElement("canvas");
    canvas.width = 160;
    canvas.height = 80;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context || drawable.width === 0 || drawable.height === 0) {
      setError("This device could not prepare the image preview.");
      if ("close" in drawable) drawable.close();
      return;
    }
    context.fillStyle = "#101210";
    context.fillRect(0, 0, 160, 80);
    const scale = fitMode === "cover" ? Math.max(160 / drawable.width, 80 / drawable.height) : Math.min(160 / drawable.width, 80 / drawable.height);
    const width = drawable.width * scale;
    const height = drawable.height * scale;
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.drawImage(drawable, (160 - width) / 2, (80 - height) / 2, width, height);
    const pixels = context.getImageData(0, 0, 160, 80).data;
    setRgba(Array.from(pixels));
    setPreviewUrl(canvas.toDataURL("image/png"));
    if ("close" in drawable) drawable.close();
  }

  async function uploadArtwork() {
    if (!rgba || !selectedPath || !confirmed) return;
    setUploading(true);
    setError("");
    setReport(null);
    try {
      const result = await invoke<ScreenUploadReport>("upload_x20_screen", { devicePath: selectedPath, rgba });
      setReport(result);
      setConfirm(false);
      setConfirmed(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setUploading(false);
    }
  }

  const detected = devices.length > 0;
  const selectedDevice = devices.find((d) => d.path === selectedPath) ?? devices[0];

  return (
    <div className="page-stack">
      <div className="experimental-banner" role="note"><strong>EXPERIMENTAL</strong><span>LCD artwork transfer is unverified on physical hardware. Proceed only with an EasySMX X20 Pro and keep it connected throughout.</span></div>
      {error && <ErrorPanel message={error} />}

      <section className="card">
        <div className="step-head"><span className="step-number">1</span><div><h2 className="card-title">Artwork editor</h2><p className="muted">Choose a still image. It is fitted to the X20 Pro’s 160 × 80 display before transfer.</p></div></div>
        <label className="file-picker">
          <input type="file" accept="image/png,image/jpeg,image/webp" disabled={uploading} onChange={(event) => loadArtwork(event.currentTarget.files?.[0])} />
          <span className="file-picker-plus"><PlusIcon size={18} /></span>
          <span><strong>Tap to choose image</strong><small>PNG, JPEG, or WebP · up to 20 MB</small></span>
        </label>
        <div className="field-label">Image fit</div>
        <SegmentedControl label="Image fit" value={fit} disabled={uploading} onChange={(nextFit) => { setFit(nextFit); if (sourceFile) loadArtwork(sourceFile, nextFit); }} options={[{ value: "cover", label: "Fill" }, { value: "contain", label: "Fit" }]} />
        <p className="muted small">Fill crops the longer dimension so no blank bars remain. Fit preserves the whole image with a dark background.</p>
        <div className="lcd-bezel">
          {previewUrl ? <img src={previewUrl} alt="Prepared X20 Pro LCD artwork preview" /> : <span className="lcd-empty">160 × 80</span>}
        </div>
        <div className="lcd-caption"><span>LIVE PREVIEW</span><span className="numeric">RGB565 · STILL</span></div>
        <Disclosure title="What this does"><p>Loads one still image locally, resizes it to 160 × 80, and prepares the RGB565 data. It does not write to the controller. The image is packed and verified in Rust; this flow writes only the screen asset and its metadata — it does not flash controller firmware.</p></Disclosure>
      </section>

      <section className="card">
        <div className="step-head"><span className="step-number">2</span><div><h2 className="card-title">USB-C OTG transfer</h2><p className="muted">Screen transfer is a USB serial operation, separate from Bluetooth settings.</p></div></div>
        <ol className="usb-steps">
          <li><span>1</span><div><strong>Turn the controller off</strong><small>Disconnect any receiver or other USB host.</small></div></li>
          <li><span>2</span><div><strong>Connect the phone as USB host</strong><small>Use a data-capable USB-C OTG adapter and cable.</small></div></li>
          <li><span>3</span><div><strong>Enter white-flash mode</strong><small>Hold M while plugging in the controller; wait for its white screen.</small></div></li>
        </ol>
        <button className="button quiet full" onClick={scanUsb} disabled={scanning || uploading}>
          <RefreshIcon size={16} /> {scanning ? "Checking USB…" : "Find X20 Pro USB device"}
        </button>
        {devices.length > 1 && (
          <label className="field-label">X20 Pro screen interface
            <select className="select" value={selectedPath} onChange={(event) => setSelectedPath(event.target.value)}>
              {devices.map((device) => <option value={device.path} key={device.path}>{device.productName || "EasySMX X20 Pro white-flash interface"} · {device.path}</option>)}
            </select>
          </label>
        )}
        {detected && selectedDevice && (
          <div className="detected-badge"><span className="detected-check"><CheckIcon size={13} /></span><div><strong>White-flash interface detected</strong><small>{selectedDevice.productName || "EasySMX X20 Pro white-flash interface"} · {selectedDevice.path}</small><small>VID:PID EEEF:268A · USB permission is requested when upload starts.</small></div></div>
        )}
        <Disclosure title="What this does"><p>Scan lists attached USB serial devices and keeps only the X20 Pro white-flash interface (VID:PID EEEF:268A). Scanning does not write or alter anything. Before writing, Rust rechecks the VID/PID and validates the LT165 chip and flash ID.</p></Disclosure>
        <button className="button primary full" onClick={() => { setConfirmed(false); setConfirm(true); }} disabled={!rgba || !selectedPath || uploading}>
          {uploading ? "Transferring and verifying…" : "Prepare screen upload"}
        </button>
        {uploading && <div className="busy-line"><span className="spinner" />Writing screen regions and checking flash CRC. Keep the cable connected.</div>}
        {report && <div className="success-panel"><strong>Screen artwork verified</strong><p>{report.message}</p><small>Chip {report.chipMagic} · Flash {report.flashId} · {report.bytesUploaded.toLocaleString()} bytes</small></div>}
      </section>

      <ModalSheet open={confirm} busy={uploading} titleId="screen-confirm-title" eyebrow="EXPERIMENTAL · BEFORE WRITING FLASH" onClose={() => setConfirm(false)}>
        <h2 id="screen-confirm-title" className="modal-title">Confirm X20 Pro screen transfer</h2>
        <p className="muted">This writes a still artwork asset and metadata to the X20 Pro screen flash. The app first verifies the X20 Pro chip and supported flash ID, then checks the written data with the controller’s CRC response.</p>
        <label className="confirm-check"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.currentTarget.checked)} /><span>I have the EasySMX X20 Pro in white-flash mode and will not unplug it during transfer.</span></label>
        {error && <ErrorPanel message={error} />}
        <Disclosure title="What this confirmation means"><p>The checkbox is an acknowledgement only. Cancel closes this dialog without writing. Write screen artwork starts the verified LT165 asset and metadata transfer; firmware-update commands are not used.</p></Disclosure>
        <div className="modal-actions">
          <button className="button quiet" onClick={() => setConfirm(false)} disabled={uploading}>Cancel</button>
          <button className="button primary" onClick={uploadArtwork} disabled={!confirmed || uploading}>{uploading ? "Transferring…" : "Write screen artwork"}</button>
        </div>
      </ModalSheet>
    </div>
  );
}
