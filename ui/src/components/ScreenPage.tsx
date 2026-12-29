import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Disclosure, ErrorPanel, ModalSheet, SegmentedControl } from "./ui";
import { CheckIcon, PlusIcon, RefreshIcon } from "./Icons";
import { decodeGif, type GifFrame } from "../gif";

type ScreenUsbDevice = { path: string; vendorId: number; productId: number; productName: string | null };
type ScreenUploadReport = { ok: boolean; path: string; chipMagic: string; flashId: string; bytesUploaded: number; crcVerified: boolean; message: string };

type StillArtwork = {
  kind: "still";
  width: number;
  height: number;
  image: ImageBitmap | HTMLImageElement;
};
type GifArtwork = {
  kind: "gif";
  width: number;
  height: number;
  frames: Array<GifFrame & { imageData?: ImageData }>;
};
type Artwork = StillArtwork | GifArtwork;
type FitMode = "cover" | "contain";
type ViewTransform = { zoom: number; x: number; y: number; rotation: number };

const LCD_W = 160;
const LCD_H = 80;
const ZOOM_MIN = 0.5;
const ZOOM_MAX = 4;
const DEFAULT_TRANSFORM: ViewTransform = { zoom: 1, x: 0, y: 0, rotation: 0 };

function clampZoom(value: number) {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, value));
}

function baseFitScale(art: Artwork, fit: FitMode, rotation: number) {
  const quarterTurn = rotation % 180 !== 0;
  const width = quarterTurn ? art.height : art.width;
  const height = quarterTurn ? art.width : art.height;
  return fit === "cover"
    ? Math.max(LCD_W / width, LCD_H / height)
    : Math.min(LCD_W / width, LCD_H / height);
}

function disposeArtwork(art: Artwork | null) {
  if (art?.kind === "still" && "close" in art.image) art.image.close();
}

function decodeViaImageElement(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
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

export default function ScreenPage() {
  const [artwork, setArtwork] = useState<Artwork | null>(null);
  const [fit, setFit] = useState<FitMode>("cover");
  const [transform, setTransform] = useState<ViewTransform>(DEFAULT_TRANSFORM);
  const [playing, setPlaying] = useState(true);
  const [frozen, setFrozen] = useState(false);
  const [transfer, setTransfer] = useState<{frames:string[],delay:number} | null>(null);
  const [devices, setDevices] = useState<ScreenUsbDevice[]>([]);
  const [selectedPath, setSelectedPath] = useState("");
  const [scanning, setScanning] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState("");
  const [report, setReport] = useState<ScreenUploadReport | null>(null);

  const loadSeqRef = useRef(0);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const touchRef = useRef<HTMLDivElement>(null);
  const scratchRef = useRef<HTMLCanvasElement | null>(null);
  const artworkRef = useRef<Artwork | null>(null);
  const transformRef = useRef<ViewTransform>(DEFAULT_TRANSFORM);
  const fitRef = useRef<FitMode>("cover");
  const frameIndexRef = useRef(0);
  const frozenRef = useRef(false);
  const drawRef = useRef<() => void>(() => {});
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const pinchRef = useRef<{ distance: number; cx: number; cy: number } | null>(null);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext("2d");
    if (!context) return;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.fillStyle = "#101210";
    context.fillRect(0, 0, LCD_W, LCD_H);

    const art = artworkRef.current;
    if (!art) return;
    const view = transformRef.current;
    const scale = baseFitScale(art, fitRef.current, view.rotation) * view.zoom;

    let source: CanvasImageSource;
    if (art.kind === "still") {
      source = art.image;
    } else {
      const frame = art.frames[frameIndexRef.current % art.frames.length];
      let scratch = scratchRef.current;
      if (!scratch) {
        scratch = document.createElement("canvas");
        scratchRef.current = scratch;
      }
      if (scratch.width !== art.width || scratch.height !== art.height) {
        scratch.width = art.width;
        scratch.height = art.height;
      }
      const scratchContext = scratch.getContext("2d");
      if (!scratchContext) return;
      if (!frame.imageData) frame.imageData = new ImageData(frame.rgba, art.width, art.height);
      scratchContext.putImageData(frame.imageData, 0, 0);
      source = scratch;
    }

    context.save();
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.translate(LCD_W / 2 + view.x, LCD_H / 2 + view.y);
    context.rotate((view.rotation * Math.PI) / 180);
    context.scale(scale, scale);
    context.drawImage(source, -art.width / 2, -art.height / 2, art.width, art.height);
    context.restore();
  }, []);

  drawRef.current = draw;

  useEffect(() => {
    drawRef.current();
  }, [transform, fit, artwork]);

  useEffect(() => {
    if (!artwork || artwork.kind !== "gif" || artwork.frames.length <= 1 || !playing || frozen) return;
    const frames = artwork.frames;
    let cancelled = false;
    let timer = 0;

    const schedule = () => {
      if (cancelled || frozenRef.current) return;
      const index = frameIndexRef.current % frames.length;
      const delay = Math.max(20, frames[index].durationMs || 100);
      timer = window.setTimeout(() => {
        if (cancelled || frozenRef.current) return;
        // Live preview always loops continuously; upload freezes the frame on screen.
        frameIndexRef.current = (index + 1) % frames.length;
        drawRef.current();
        schedule();
      }, delay);
    };
    schedule();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [artwork, playing, frozen]);

  useEffect(() => () => {
    loadSeqRef.current++;
    disposeArtwork(artworkRef.current);
    artworkRef.current = null;
  }, []);

  const applyTransform = useCallback((next: ViewTransform) => {
    transformRef.current = next;
    setTransform(next);
    drawRef.current();
  }, []);

  function resetView() {
    applyTransform(DEFAULT_TRANSFORM);
  }

  function rotateView() {
    applyTransform({ ...transformRef.current, rotation: (transformRef.current.rotation + 90) % 360 });
  }

  function changeZoom(value: number) {
    applyTransform({ ...transformRef.current, zoom: clampZoom(value) });
  }

  function pointerGesture() {
    const points = [...pointersRef.current.values()];
    if (points.length < 2) return null;
    const [a, b] = points;
    return {
      distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
      cx: (a.x + b.x) / 2,
      cy: (a.y + b.y) / 2,
    };
  }

  function pointerDelta(dx: number, dy: number) {
    const element = touchRef.current;
    if (!element) return { dx: 0, dy: 0 };
    const rect = element.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return { dx: 0, dy: 0 };
    return { dx: (dx * LCD_W) / rect.width, dy: (dy * LCD_H) / rect.height };
  }

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (!artworkRef.current || uploading) return;
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* pointer may already be captured */ }
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointersRef.current.size >= 2) pinchRef.current = pointerGesture();
  }

  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const previous = pointersRef.current.get(event.pointerId);
    if (!previous) return;
    event.preventDefault();
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const current = transformRef.current;
    if (pointersRef.current.size === 1) {
      const delta = pointerDelta(event.clientX - previous.x, event.clientY - previous.y);
      applyTransform({ ...current, x: current.x + delta.dx, y: current.y + delta.dy });
    } else if (pointersRef.current.size >= 2) {
      const gesture = pointerGesture();
      const last = pinchRef.current;
      if (gesture && last) {
        const factor = gesture.distance / last.distance;
        const delta = pointerDelta(gesture.cx - last.cx, gesture.cy - last.cy);
        applyTransform({
          ...current,
          zoom: clampZoom(current.zoom * factor),
          x: current.x + delta.dx,
          y: current.y + delta.dy,
        });
      }
      pinchRef.current = gesture;
    }
  }

  function finishPointer(event: ReactPointerEvent<HTMLDivElement>) {
    pointersRef.current.delete(event.pointerId);
    pinchRef.current = pointersRef.current.size >= 2 ? pointerGesture() : null;
  }

  async function loadArtwork(file?: File) {
    if (!file) return;
    const seq = ++loadSeqRef.current;
    setError("");
    setReport(null);
    setTransfer(null);
    setConfirm(false);
    setConfirmed(false);
    frozenRef.current = false;
    setFrozen(false);
    if (file.size > 20 * 1024 * 1024) {
      setError("Choose an image smaller than 20 MB.");
      return;
    }

    disposeArtwork(artworkRef.current);
    artworkRef.current = null;
    setArtwork(null);
    frameIndexRef.current = 0;
    transformRef.current = DEFAULT_TRANSFORM;
    setTransform(DEFAULT_TRANSFORM);
    setPlaying(true);

    try {
      const head = new Uint8Array(await file.slice(0, 6).arrayBuffer());
      if (seq !== loadSeqRef.current) return;
      const isGif = head.length >= 6 && head[0] === 0x47 && head[1] === 0x49 && head[2] === 0x46;
      let loaded: Artwork;

      if (isGif) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (seq !== loadSeqRef.current) return;
        const decoded = decodeGif(bytes);
        loaded = { kind: "gif", width: decoded.width, height: decoded.height, frames: decoded.frames };
      } else {
        // Decode the picked file directly. (A blob: object URL silently fails
        // to load in this WebView, which left earlier previews empty.)
        let drawable: ImageBitmap | HTMLImageElement | null = null;
        if ("createImageBitmap" in window) {
          try { drawable = await createImageBitmap(file); } catch { drawable = null; }
        }
        if (!drawable) drawable = await decodeViaImageElement(file);
        if (seq !== loadSeqRef.current) {
          if ("close" in drawable) drawable.close();
          return;
        }
        if (drawable.width === 0 || drawable.height === 0) {
          if ("close" in drawable) drawable.close();
          throw new Error("empty image");
        }
        loaded = { kind: "still", width: drawable.width, height: drawable.height, image: drawable };
      }

      if (seq !== loadSeqRef.current) {
        disposeArtwork(loaded);
        return;
      }
      artworkRef.current = loaded;
      setArtwork(loaded);
      drawRef.current();
    } catch (reason) {
      if (seq !== loadSeqRef.current) return;
      const detail = reason instanceof Error && reason.message ? ` (${reason.message})` : "";
      setError(`That image could not be decoded${detail}. Try a PNG, JPEG, WebP, or GIF file. HEIC/HEIF photos from some cameras aren’t supported by the in-app preview — convert that photo to JPEG first, then choose it again.`);
    }
  }

  function prepareUpload() {
    if (!artwork || !selectedPath || uploading) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return;
    frozenRef.current = true;
    setFrozen(true);
    setError("");
    setReport(null);
    setConfirmed(false);
    const saved = frameIndexRef.current;
    try {
      const gif = artwork.kind === "gif" ? artwork.frames : [];
      const count = Math.min(122, gif.length || 1);
      const duration = gif.reduce((sum, frame) => sum + frame.durationMs, 0);
      const delay = Math.min(2550, Math.max(20, Math.round(duration / count / 10) * 10));
      const frames: string[] = [];
      for (let i = 0; i < count; i++) {
        frameIndexRef.current = Math.floor(i * gif.length / count);
        drawRef.current();
        const data = context.getImageData(0, 0, LCD_W, LCD_H).data;
        let binary = "";
        for (let j = 0; j < data.length; j += 4096)
          binary += String.fromCharCode(...data.subarray(j, j + 4096));
        frames.push(btoa(binary));
      }
      setTransfer({ frames, delay });
    } catch {
      frozenRef.current = false;
      setFrozen(false);
      setError("Could not prepare screen frames. Try a smaller GIF.");
      return;
    } finally {
      frameIndexRef.current = saved;
      drawRef.current();
    }
    setConfirm(true);
  }

  function closeConfirm() {
    if (uploading) return;
    setConfirm(false);
    setConfirmed(false);
    setTransfer(null);
    frozenRef.current = false;
    setFrozen(false);
  }

  async function uploadArtwork() {
    if (!transfer || !selectedPath || !confirmed) return;
    setUploading(true);
    setError("");
    setReport(null);
    try {
      const result = await invoke<ScreenUploadReport>("upload_x20_screen", { devicePath: selectedPath, ...transfer });
      setReport(result);
      setConfirm(false);
      setConfirmed(false);
      setTransfer(null);
      frozenRef.current = false;
      setFrozen(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setUploading(false);
    }
  }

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

  const detected = devices.length > 0;
  const selectedDevice = devices.find((d) => d.path === selectedPath) ?? devices[0];
  const animated = artwork?.kind === "gif" && artwork.frames.length > 1;
  const zoomPct = ((transform.zoom - ZOOM_MIN) / (ZOOM_MAX - ZOOM_MIN)) * 100;
  const controlsDisabled = !artwork || uploading;

  return (
    <div className="page-stack">
      <div className="experimental-banner" role="note"><strong>EXPERIMENTAL</strong><span>LCD artwork transfer is unverified on physical hardware. Proceed only with an EasySMX X20 Pro and keep it connected throughout.</span></div>
      {error && <ErrorPanel message={error} />}

      <section className="card">
        <div className="step-head"><span className="step-number">1</span><div><h2 className="card-title">Artwork editor</h2><p className="muted">Choose a still image or animated GIF, then adjust the live preview for the X20 Pro’s 160 × 80 display.</p></div></div>
        <label className="file-picker">
          <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" disabled={uploading} onClick={(event) => { event.currentTarget.value = ""; }} onChange={(event) => loadArtwork(event.currentTarget.files?.[0])} />
          <span className="file-picker-plus"><PlusIcon size={18} /></span>
          <span><strong>Tap to choose image or GIF</strong><small>PNG, JPEG, WebP, or GIF · up to 20 MB</small></span>
        </label>

        <div className="field-label">Starting fit</div>
        <SegmentedControl
          label="Image fit"
          value={fit}
          disabled={uploading}
          onChange={(nextFit) => {
            setFit(nextFit);
            fitRef.current = nextFit;
            resetView();
          }}
          options={[{ value: "cover", label: "Fill" }, { value: "contain", label: "Fit" }]}
        />
        <p className="muted small">Fill crops the longer dimension so no blank bars remain. Fit preserves the whole image with a dark background. Switching resets the view.</p>

        <div className="lcd-bezel">
          <div
            className={`lcd-touch ${artwork ? "has-art" : ""}`}
            ref={touchRef}
            data-pinch-zoom
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={finishPointer}
            onPointerCancel={finishPointer}
            onContextMenu={(event) => event.preventDefault()}
          >
            <canvas ref={canvasRef} width={LCD_W} height={LCD_H} className="lcd-canvas" aria-label="Live X20 Pro LCD artwork preview" />
            {!artwork && <span className="lcd-empty">160 × 80</span>}
          </div>
        </div>
        <div className="lcd-caption">
          <span>LIVE PREVIEW{frozen ? " · FROZEN" : animated && !playing ? " · PAUSED" : ""}</span>
          <span className="numeric">{animated ? "GIF · ANIMATED" : "RGB565 · STILL"}</span>
        </div>

        <div className="editor-controls">
          <div className="zoom-row">
            <button type="button" className="zoom-btn" aria-label="Zoom out" disabled={controlsDisabled || transform.zoom <= ZOOM_MIN} onClick={() => changeZoom(transform.zoom / 1.2)}>−</button>
            <input
              type="range"
              min={ZOOM_MIN}
              max={ZOOM_MAX}
              step={0.01}
              value={transform.zoom}
              disabled={controlsDisabled}
              aria-label="Preview zoom"
              style={{ "--pct": `${zoomPct}%` } as CSSProperties}
              onChange={(event) => changeZoom(Number(event.currentTarget.value))}
            />
            <button type="button" className="zoom-btn" aria-label="Zoom in" disabled={controlsDisabled || transform.zoom >= ZOOM_MAX} onClick={() => changeZoom(transform.zoom * 1.2)}>+</button>
            <span className="zoom-badge numeric">{Math.round(transform.zoom * 100)}%</span>
          </div>
          <div className="editor-actions">
            <button type="button" className="button quiet editor-btn" disabled={controlsDisabled} onClick={rotateView}>Rotate 90°</button>
            <button type="button" className="button quiet editor-btn" disabled={controlsDisabled} onClick={resetView}>Reset view</button>
            {animated && (
              <button type="button" className="button quiet editor-btn" disabled={controlsDisabled || frozen} onClick={() => setPlaying((value) => !value)}>
                {playing ? "Pause GIF" : "Play GIF"}
              </button>
            )}
          </div>
          <p className="muted small editor-hint">
            Drag the preview to move the artwork, pinch with two fingers to zoom, or use the slider and Rotate button.
            {animated ? " GIFs loop continuously in the live preview; use Pause to hold a frame, and upload sends the animation." : ""}
            {frozen ? " Preview paused during transfer preparation." : ""}
          </p>
        </div>

        <Disclosure title="What this does"><p>Loads an image or animated GIF locally and composes the current frame at 160 × 80. Drag to pan, pinch (or use the zoom slider) to scale, Rotate 90° to turn it, and Reset view to start again. Animated GIFs loop continuously in the live preview regardless of the file’s loop setting; use Pause GIF to hold the current frame. The controller uses a single frame delay. Long animations are sampled to fit 122 frames and playback speed may vary. Nothing is written to the controller until you confirm the transfer in step 2. The image is packed and verified in Rust; this flow writes only the screen asset and its metadata — it does not flash controller firmware.</p></Disclosure>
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
        <button className="button primary full" onClick={prepareUpload} disabled={!artwork || !selectedPath || uploading}>
          {uploading ? "Transferring and verifying…" : "Prepare screen upload"}
        </button>
        {uploading && <div className="busy-line"><span className="spinner" />Writing screen regions and checking flash CRC. Keep the cable connected.</div>}
        {report && <div className="success-panel"><strong>Screen artwork verified</strong><p>{report.message}</p><small>Chip {report.chipMagic} · Flash {report.flashId} · {report.bytesUploaded.toLocaleString()} bytes</small></div>}
      </section>

      <ModalSheet open={confirm} busy={uploading} titleId="screen-confirm-title" eyebrow="EXPERIMENTAL · BEFORE WRITING FLASH" onClose={closeConfirm}>
        <h2 id="screen-confirm-title" className="modal-title">Confirm X20 Pro screen transfer</h2>
        <p className="muted">This writes {transfer && transfer.frames.length > 1 ? `an animation with ${transfer.frames.length} frames at ${transfer.delay} ms per frame` : "a still image"} as an artwork asset and metadata to the X20 Pro screen flash. The app first verifies the X20 Pro chip and supported flash ID, then checks the written data with the controller’s CRC response.</p>
        <label className="confirm-check"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.currentTarget.checked)} /><span>I have the EasySMX X20 Pro in white-flash mode and will not unplug it during transfer.</span></label>
        {error && <ErrorPanel message={error} />}
        <Disclosure title="What this confirmation means"><p>The checkbox is an acknowledgement only. Cancel closes this dialog without writing and resumes a GIF preview. Write screen artwork starts the verified LT165 asset and metadata transfer; firmware-update commands are not used.</p></Disclosure>
        <div className="modal-actions">
          <button className="button quiet" onClick={closeConfirm} disabled={uploading}>Cancel</button>
          <button className="button primary" onClick={uploadArtwork} disabled={!confirmed || uploading}>{uploading ? "Transferring…" : "Write screen artwork"}</button>
        </div>
      </ModalSheet>
    </div>
  );
}
