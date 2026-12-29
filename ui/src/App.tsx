import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

type ControllerStatus = {
  connected: boolean;
  model: string | null;
  address: string | null;
  firmware: string | null;
  batteryPercent: number | null;
  batteryLevel: number | null;
  charging: boolean | null;
  message: string;
};

type View = "overview" | "live" | "studio" | "display" | "device" | "vader";
type VaderUsbDevice = { deviceName: string; vendorId: number; productId: number; manufacturer: string; product: string; permissionGranted: boolean; interfaces: Array<{ id: number; class: number; subclass: number; protocol: number; endpoints: Array<{ address: number; direction: "in" | "out"; type: number; maxPacketSize: number }> }> };
type VaderIdentity = { deviceType: number; model: string; connectType: string; batteryLevel: number; charging: boolean; firmware: Record<string, string | null>; protocol: "legacy-7.1" | "gpa6-7.2"; featuresRaw: number | null };
type VaderFirmwareUpdateInfo = { currentVersion: string; latestVersion: string | null; updateAvailable: boolean; downloadUrl: string | null; releaseNotes: string | null; message: string };
type VaderUsbBridgeApi = {
  listDevices(): string;
  requestPermission(deviceName: string): string;
  hasPermission(deviceName: string): boolean;
  openDevice(deviceName: string): string;
  writeReport(deviceName: string, reportHex: string, unnumbered: boolean): string;
  readReport(deviceName: string, timeoutMs: number, unnumbered: boolean): string;
  closeDevice(deviceName: string): string;
};
declare global {
  interface Window {
    EasyFkVaderUsb?: VaderUsbBridgeApi;
  }
}
type ControllerFinish = "black" | "white";
type ControllerSide = "front" | "rear";

// X20 Pro product artwork from Voltgeist (Amjad AAYD), GPL-3.0-or-later — see THIRD_PARTY.md.
const CONTROLLER_ART: Record<ControllerFinish, Record<ControllerSide, string>> = {
  black: {
    front: "/controllers/x20_pro/front-full.webp",
    rear: "/controllers/x20_pro/rear-full.webp",
  },
  white: {
    front: "/controllers/x20_pro/finishes/white/front-full.webp",
    rear: "/controllers/x20_pro/finishes/white/rear-full.webp",
  },
};

type CurveConfig = { innerDeadzone: number; outerFull: number; p1x: number; p1y: number; p2x: number; p2y: number };
type MacroStepConfig = { keys: string[]; durationMs: number; isPause: boolean };
type MacroSlotConfig = { slotName: string; loopIntervalMs: number; triggerMode: number; steps: MacroStepConfig[] };
type StudioConfig = {
  remaps: Record<string, string>;
  leftStick: CurveConfig; rightStick: CurveConfig; leftTrigger: CurveConfig; rightTrigger: CurveConfig;
  invertY: boolean; swapSticks: boolean;
  masterIntensityPct: number; leftGripPct: number; rightGripPct: number; leftTriggerPct: number; rightTriggerPct: number;
  idleShutdownMinutes: number | null;
  turbo: Record<string, string>;
  turboSpeedHz: number;
  rgbColorHex: string; rgbMode: string; rgbBrightness: number;
  macros: MacroSlotConfig[];
};
type ControllerConfig = StudioConfig & { errors: string[] };
type ApplyReport = { verifiedReadback: boolean; sectionsApplied: string[]; sectionsUnchanged: string[]; sectionsSkipped: string[]; summary: string };

const REMAP_BUTTONS = ["A", "B", "X", "Y", "LB", "RB", "LT", "RT", "D-pad Down", "D-pad Up", "D-pad Right", "D-pad Left", "L3", "R3", "View", "Menu"];
// Buttons the X20 Pro turbo record supports (HostMenu kind 4 list order).
const TURBO_BUTTONS = ["A", "B", "X", "Y", "LB", "RB", "LT", "RT", "D-pad Down", "D-pad Up", "D-pad Right", "D-pad Left"];
function turboHzFromMs(ms: number): number {
  if (!ms || ms < 1) return 10;
  return Math.min(30, Math.max(1, Math.round(1000 / ms)));
}
function turboMsFromHz(hz: number): number {
  const h = Math.min(30, Math.max(1, hz || 10));
  return Math.round(1000 / h);
}
const CURVE_PRESETS: Record<string, { label: string; p1x: number; p1y: number; p2x: number; p2y: number }> = {
  default: { label: "Default", p1x: 33, p1y: 33, p2x: 67, p2y: 67 },
  quick: { label: "Quick", p1x: 22, p1y: 42, p2x: 56, p2y: 82 },
  slow: { label: "Slow", p1x: 42, p1y: 22, p2x: 78, p2y: 54 },
  smooth: { label: "Smooth", p1x: 38, p1y: 26, p2x: 64, p2y: 74 },
  fine: { label: "Fine", p1x: 46, p1y: 28, p2x: 74, p2y: 64 },
};
function defaultCurve(): CurveConfig { return { innerDeadzone: 0, outerFull: 100, p1x: 33, p1y: 33, p2x: 67, p2y: 67 }; }
function defaultStudioConfig(): StudioConfig {
  const remaps: Record<string, string> = {};
  for (const b of REMAP_BUTTONS) remaps[b] = b;
  return {
    remaps, leftStick: defaultCurve(), rightStick: defaultCurve(), leftTrigger: defaultCurve(), rightTrigger: defaultCurve(),
    invertY: false, swapSticks: false,
    masterIntensityPct: 100, leftGripPct: 85, rightGripPct: 85, leftTriggerPct: 75, rightTriggerPct: 75, idleShutdownMinutes: null, turbo: {}, turboSpeedHz: 10,
    rgbColorHex: "#3D8BFF", rgbMode: "Solid", rgbBrightness: 70,
    macros: [1, 2, 3, 4, 5, 6].map((i) => ({ slotName: `M${i}`, loopIntervalMs: 0, triggerMode: 0, steps: [] })),
  };
}

const initialStatus: ControllerStatus = {
  connected: false,
  model: null,
  address: null,
  firmware: null,
  batteryPercent: null,
  batteryLevel: null,
  charging: null,
  message: "Connect to the X20 Pro over Bluetooth to get started.",
};

function hexToBytes(hex: string): number[] { return (hex.match(/../g) ?? []).map((s) => Number.parseInt(s, 16)); }

type ErrorExplanation = { title: string; what: string; fixes: string[] };

function explainError(message: string): ErrorExplanation {
  if (/Macro \S+ read-back did not match/.test(message)) {
    return {
      title: "Macro write wasn’t confirmed by the controller",
      what: "The controller accepted (ACKed) the macro chunks, but when EasyFK read the slot back, the stored steps were different from what was sent — so EasyFK stopped instead of claiming success. Sections applied before Macros (buttons, curves, vibration, RGB) may already be saved and verified; only the macro slot is in question.",
      fixes: [
        "Tap “Read from controller” and open the same M-slot to see what is actually stored there now.",
        "Keep the macro to at most 42 steps, with every duration at least 5 ms (the live recorder already snaps timings for you).",
        "Remove unsupported keys if you typed steps by hand — macros support face buttons, bumpers, triggers, D-pad, L3/R3, View/Menu and stick directions, but not Home, Capture or the paddle buttons themselves.",
        "Keep the controller awake and nearby, then apply again.",
        "If it repeats, try a shorter test macro (2–3 steps). If that also fails, copy the exact text under “Technical details” and report it — it tells us how the stored steps differ.",
      ],
    };
  }
  if (/read-back did not match/.test(message)) {
    return {
      title: "A setting didn’t read back the same after writing",
      what: "EasyFK wrote a section, read it straight back from the controller, and the stored values differed — so the apply stopped at that section rather than reporting a false success. Sections listed as applied before it were verified and saved.",
      fixes: [
        "Tap “Read from controller” to see what the pad actually stored for that section.",
        "Keep the controller awake, close to the phone, and undisturbed during Apply, then try again.",
        "If the same section keeps failing, re-apply with that section reset to defaults and note the exact section name under “Technical details”.",
      ],
    };
  }
  if (/rejected .* chunk|ACK [0-9a-f]*/i.test(message)) {
    return {
      title: "The controller rejected part of a write",
      what: "A data chunk reached the controller but it answered with an error instead of its OK acknowledgement, so EasyFK stopped before writing anything further.",
      fixes: [
        "Make sure no other app (official EasySMX/KeyLinker app, another phone) is connected to the controller at the same time.",
        "Wake the controller with any button, keep it near the phone, and reconnect if needed.",
        "Retry the apply. If the same chunk keeps failing, report the exact text under “Technical details”.",
      ],
    };
  }
  if (/Timed out|did not answer|empty record|empty macro record|exceeded 16 chunks/i.test(message)) {
    return {
      title: "The controller didn’t reply in time",
      what: "EasyFK sent a request but got no (or an incomplete) answer before the timeout. The Bluetooth link was probably sleeping, too far away, or busy.",
      fixes: [
        "Wake the controller by pressing any button and keep it within a couple of metres of the phone.",
        "Turn the controller’s Bluetooth mode on and re-tap Connect on the Overview tab if it disconnected.",
        "Retry the read/apply. Avoid applying while the controller screen is asleep.",
      ],
    };
  }
  if (/No X20 Pro is connected|disconnected|reply channel closed/i.test(message)) {
    return {
      title: "Controller connection was lost",
      what: "EasyFK no longer has a live Bluetooth link to the X20 Pro, so nothing was read or written in this step.",
      fixes: [
        "Go to the Overview tab and tap “Connect X20 Pro” again.",
        "Switch the controller to Bluetooth mode and keep it near the phone.",
        "If it connects then drops repeatedly, move away from other Bluetooth devices and retry.",
      ],
    };
  }
  if (/does not verify|no longer verifies|none identified itself/i.test(message)) {
    return {
      title: "That device isn’t an EasySMX X20 Pro (or isn’t in config mode)",
      what: "EasyFK only talks to a controller that identifies exactly as VID:PID 1020:2006. The connected device didn’t, so EasyFK refused to read or change any settings.",
      fixes: [
        "Use an EasySMX X20 Pro — other KeyLinker pads (X20, X10, …) are deliberately rejected.",
        "Put the controller in its Bluetooth/configuration mode and scan again.",
        "Close other companion apps that may be holding the Bluetooth connection.",
      ],
    };
  }
  if (/No matching BLE device|Could not start Bluetooth scan/i.test(message)) {
    return {
      title: "No controller found while scanning",
      what: "EasyFK didn’t find a matching Bluetooth configuration device during the scan window.",
      fixes: [
        "Turn the controller on in Bluetooth mode so it advertises, and keep it near the phone.",
        "Make sure phone Bluetooth is on, then tap Connect again.",
        "Wake the controller with any button press before scanning.",
      ],
    };
  }
  if (/Bluetooth permission|Bluetooth service did not initialize/i.test(message)) {
    return {
      title: "Bluetooth access problem in the app",
      what: "Android hasn’t granted EasyFK Bluetooth/Nearby-devices access, or the Bluetooth service didn’t start inside the app.",
      fixes: [
        "Allow “Nearby devices” (and Bluetooth) permission when Android asks, or enable it in Settings → Apps → EasyFK → Permissions.",
        "Close and reopen EasyFK, then tap Connect again.",
      ],
    };
  }
  if (/unknown|remap|macro slot|RGB color|loop interval|duration|steps|too large|outside/i.test(message)) {
    return {
      title: "A value in Studio isn’t valid for the X20 Pro",
      what: "EasyFK checked your settings before touching the controller and found something it can’t encode or the pad can’t store, so nothing was written.",
      fixes: [
        "Check the field named in the technical details below (key names, macro slot, RGB hex like #3D8BFF, durations).",
        "For hand-typed macro steps use supported keys: A B X Y LB RB LT RT L3 R3 D-pad directions View Menu, plus LS/RS stick directions and pauses are automatic in the recorder.",
        "Reduce long macros (max 42 steps) and avoid 0 ms durations, then apply again.",
      ],
    };
  }
  if (/LT165|NOR flash|white-flash|Screen .*CRC|Screen flash|USB serial|screen interface|USB device/i.test(message)) {
    return {
      title: "Screen (USB-C OTG) transfer problem",
      what: "The experimental LCD transfer failed its identity, handshake, or CRC safety check. EasyFK only reports success after the controller’s CRC read-back matches, so a failure here means the artwork was not confirmed saved.",
      fixes: [
        "Power the controller off, then hold M while plugging in USB-C OTG until the screen turns white (white-flash mode), and keep it plugged in throughout.",
        "Use a data-capable USB-C OTG adapter/cable, accept Android’s USB permission prompt, and scan again.",
        "Retry once. If a CRC/chunk error repeats, don’t keep retrying blindly — report the exact text under “Technical details” (chip/flash info matters).",
      ],
    };
  }
  if (/Refusing unsafe|Refusing malformed/i.test(message)) {
    return {
      title: "Safety guard blocked a malformed request",
      what: "EasyFK’s protocol guard refused to send a packet that didn’t pass its safety checks (firmware/bootloader and unknown opcodes are always blocked). This shouldn’t happen during normal use.",
      fixes: [
        "Retry once from a fresh Read from controller.",
        "If it persists, report the exact text under “Technical details” — include what you tapped.",
      ],
    };
  }
  return {
    title: "Something went wrong",
    what: "EasyFK stopped safely and didn’t claim anything was saved. The exact technical message is kept below for diagnosis.",
    fixes: [
      "Keep the controller awake and near the phone, then retry once.",
      "If it repeats, copy the text under “Technical details” and report it with what you were trying to do.",
    ],
  };
}

function ErrorPanel({ message }: { message: string }) {
  const explanation = explainError(message);
  return (
    <div className="error-panel" role="alert">
      <strong>{explanation.title}</strong>
      <p>{explanation.what}</p>
      <ol className="error-fixes">
        {explanation.fixes.map((fix) => <li key={fix}>{fix}</li>)}
      </ol>
      <details className="what-does"><summary>Technical details</summary><p>{message}</p></details>
    </div>
  );
}

function App() {
  const [view, setView] = useState<View>("overview");
  const [status, setStatus] = useState(initialStatus);
  const [busy, setBusy] = useState(false);
  const [busyLabel, setBusyLabel] = useState("");
  const [error, setError] = useState("");
  const [finish, setFinish] = useState<ControllerFinish>("black");
  const [side, setSide] = useState<ControllerSide>("front");

  const connected = status.connected;

  async function connect() {
    setBusy(true);
    setBusyLabel("Checking Bluetooth and scanning…");
    setError("");
    setStatus({ ...initialStatus, message: "Looking for the X20 Pro configuration service." });
    try {
      const permission = await invoke<boolean>("bluetooth_ready");
      if (!permission) {
        throw new Error("Bluetooth access was not granted. Allow Nearby devices and try again.");
      }
      setBusyLabel("Verifying controller identity…");
      const result = await invoke<ControllerStatus>("scan_and_connect_x20_pro");
      setStatus(result);
      setView("overview");
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      setError(message);
      setStatus({ ...initialStatus, message: "No controller connection was established." });
    } finally {
      setBusy(false);
      setBusyLabel("");
    }
  }

  async function refresh() {
    setBusy(true);
    setBusyLabel("Reading controller status…");
    setError("");
    try {
      setStatus(await invoke<ControllerStatus>("read_controller_status"));
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      setError(message);
      setStatus(initialStatus);
    } finally {
      setBusy(false);
      setBusyLabel("");
    }
  }

  async function disconnect() {
    setBusy(true);
    setError("");
    try {
      await invoke("disconnect_controller");
      setStatus(initialStatus);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <a className="brand" href="#home" onClick={() => setView("overview")} aria-label="EasyFK home">
          <span className="brand-mark" aria-hidden="true"><img src="/brand-icon.png" alt="" draggable={false} /></span>
          <span className="brand-copy"><strong>EASYFK</strong><small>BY NANZLAB · MULTI-CONTROLLER</small></span>
        </a>
        <div className="top-status">
          <span className={`status-mark ${connected ? "is-connected" : ""}`} />
          <span>{connected ? "Connected" : "Not connected"}</span>
        </div>
      </header>

      <nav className="nav-tabs" aria-label="Main navigation">
        {(["overview", "vader", "live", "studio", "display", "device"] as View[]).map((item) => (
          <button
            className={`nav-tab ${view === item ? "active" : ""}`}
            key={item}
            onClick={() => setView(item)}
          >
            {item === "overview" ? "Overview" : item === "vader" ? "Vader 5 Pro" : item === "live" ? "Live test" : item === "studio" ? "Studio" : item === "display" ? "Display" : "Device"}
          </button>
        ))}
      </nav>

      <section className="page-heading">
        <div className="eyebrow">{view === "vader" ? "FLYDIGI · VADER 5 PRO" : "EASYSMX · X20 PRO"}</div>
        <h1>{view === "overview" ? "Controller overview" : view === "vader" ? "Vader 5 Pro support" : view === "live" ? "Live button test" : view === "studio" ? "Controller studio" : view === "display" ? "Front display artwork" : "Device details"}</h1>
        <p>{view === "display" ? "Use USB-C OTG to transfer artwork in the controller’s white-flash screen mode." : view === "live" ? "Press the physical buttons on your paired controller and watch each press land here, with millisecond timings." : view === "vader" ? "Configure the Vader over its USB-C cable or 2.4 GHz receiver via USB OTG. Bluetooth remains gameplay-only." : "Bluetooth configuration for your X20 Pro. Settings use BLE; screen artwork uses USB-C OTG."}</p>
      </section>

      {view === "overview" && (
        <>
          <section className="controller-panel">
            <div className="panel-topline">
              <div>
                <div className="section-label">YOUR CONTROLLER</div>
                <h2>{connected ? "EasySMX X20 Pro" : "Ready when you are"}</h2>
              </div>
              <span className={`connection-tag ${connected ? "online" : "offline"}`}>
                <span className="tag-dot" />{connected ? "ONLINE" : "OFFLINE"}
              </span>
            </div>
            <div className={`controller-art ${connected ? "is-connected" : ""}`}>
              <img
                className="controller-photo"
                src={CONTROLLER_ART[finish][side]}
                alt={`EasySMX X20 Pro ${finish} finish, ${side} view`}
                draggable={false}
              />
              <div className="art-caption">X20 PRO <span>·</span> {finish.toUpperCase()} <span>·</span> {side.toUpperCase()}</div>
            </div>
            <div className="art-controls">
              <div className="art-toggle" role="group" aria-label="Controller side">
                <button type="button" aria-pressed={side === "front"} className={side === "front" ? "active" : ""} onClick={() => setSide("front")}>Front</button>
                <button type="button" aria-pressed={side === "rear"} className={side === "rear" ? "active" : ""} onClick={() => setSide("rear")}>Rear · paddles</button>
              </div>
              <div className="art-toggle" role="group" aria-label="Controller finish">
                <button type="button" aria-pressed={finish === "black"} className={finish === "black" ? "active" : ""} onClick={() => setFinish("black")}>Black</button>
                <button type="button" aria-pressed={finish === "white"} className={finish === "white" ? "active" : ""} onClick={() => setFinish("white")}>White</button>
              </div>
            </div>
            <div className="connection-summary">
              <span className="summary-icon" aria-hidden="true">{connected ? "✓" : "↗"}</span>
              <div><strong>{connected ? "Identity verified" : "Connect your controller"}</strong><p>{status.message}</p></div>
            </div>
            {error && <ErrorPanel message={error} />}
            {busy && <div className="busy-line"><span className="spinner" />{busyLabel}</div>}
            <div className="action-row">
              {connected ? (
                <>
                  <button className="button primary" onClick={refresh} disabled={busy}>Refresh status</button>
                  <button className="button quiet" onClick={disconnect} disabled={busy}>Disconnect</button>
                </>
              ) : (
                <button className="button primary connect-button" onClick={connect} disabled={busy}>
                  {busy ? "Connecting…" : "Connect X20 Pro"}<span aria-hidden="true">→</span>
                </button>
              )}
            </div>
            <details className="what-does action-help"><summary>What this does</summary><p>{connected ? "Refresh status re-reads the exact model identity and optional BLE battery level. Disconnect closes the active BLE session; it does not reset or modify controller settings." : "Connect requests Android Nearby Devices permission, scans for KeyLinker BLE devices, and accepts only the X20 Pro identity. It sends a read-only identity query; it does not alter settings."}</p></details>
          </section>

          <section className="telemetry-grid" aria-label="Controller status">
            <article className="telemetry-card">
              <span className="telemetry-label">BATTERY</span>
              <strong>{status.batteryPercent != null ? `${status.batteryPercent}%` : status.batteryLevel == null ? "—" : `${status.batteryLevel * 25}%`}</strong>
              <div className="battery-track"><span className={`battery-fill level-${Math.round((status.batteryPercent ?? (status.batteryLevel == null ? 0 : status.batteryLevel * 25)) / 10) * 10}`} /></div>
              <small>{status.batteryPercent == null && status.batteryLevel == null ? "Not exposed over BLE by this pad right now" : status.charging ? `Charging${status.batteryLevel != null && status.batteryPercent == null ? ` · level ${status.batteryLevel} of 4` : ""}` : status.batteryPercent != null ? (status.batteryLevel != null ? "Pad reports 4 levels · shown as %" : "From BLE battery service") : `Level ${status.batteryLevel} of 4 · shown as %`}</small>
            </article>
            <article className="telemetry-card">
              <span className="telemetry-label">FIRMWARE</span>
              <strong>{status.firmware ?? "—"}</strong>
              <small>{status.firmware ? "Reported by controller" : "Read on connect"}</small>
            </article>
          </section>

          <section className="notice-panel">
            <span className="notice-symbol">i</span>
            <div><strong>Verified Studio writes</strong><p>Studio reads every configuration record from the controller first, writes only the sections you changed, then reads each one back and compares it before reporting success. Firmware and bootloader commands stay blocked.</p></div>
          </section>
        </>
      )}

      {view === "vader" && <Vader5Page />}
      {view === "live" && <LiveTestPage finish={finish} side={side} />}
      {view === "studio" && <StudioPage connected={connected} />}
      {view === "display" && <ScreenPage />}
      {view === "device" && <DevicePage status={status} connected={connected} />}

      <footer className="footer"><span>EASYFK · BY NANZLAB</span><span>ANDROID 17 · API 37 TARGET</span></footer>
    </main>
  );
}

function SliderRow({ label, value, onChange, disabled }: { label: string; value: number; onChange: (v: number) => void; disabled?: boolean }) {
  return (
    <label className="studio-slider">
      <span>{label}</span>
      <input type="range" min={0} max={100} value={value} disabled={disabled} onChange={(e) => onChange(Number(e.currentTarget.value))} />
      <strong>{value}%</strong>
    </label>
  );
}

function VibSliderRow({ label, value, onChange, onToggle, disabled }: { label: string; value: number; onChange: (v: number) => void; onToggle: (on: boolean) => void; disabled?: boolean }) {
  const isOn = value > 0;
  return (
    <div className="studio-slider vib-slider">
      <span>{label}</span>
      <input type="range" min={0} max={100} value={value} disabled={disabled || !isOn} onChange={(e) => onChange(Number(e.currentTarget.value))} aria-label={`${label} level`} />
      <label className="vib-switch">
        <input type="checkbox" checked={isOn} disabled={disabled} onChange={(e) => onToggle(e.currentTarget.checked)} aria-label={`${label} on/off`} />
        <strong>{value}%</strong>
      </label>
    </div>
  );
}

function CurveEditor({ title, curve, onChange, disabled }: { title: string; curve: CurveConfig; onChange: (c: CurveConfig) => void; disabled?: boolean }) {
  const set = (key: keyof CurveConfig) => (v: number) => onChange({ ...curve, [key]: v });
  return (
    <article className="studio-card">
      <div className="studio-card-head">
        <h3>{title}</h3>
        <select aria-label={`${title} preset`} disabled={disabled} defaultValue="" onChange={(e) => {
          const p = CURVE_PRESETS[e.currentTarget.value];
          if (p) onChange({ ...curve, p1x: p.p1x, p1y: p.p1y, p2x: p.p2x, p2y: p.p2y });
          e.currentTarget.value = "";
        }}>
          <option value="" disabled>Preset…</option>
          {Object.entries(CURVE_PRESETS).map(([id, p]) => <option key={id} value={id}>{p.label}</option>)}
        </select>
      </div>
      <SliderRow label="Inner deadzone" value={curve.innerDeadzone} onChange={set("innerDeadzone")} disabled={disabled} />
      <SliderRow label="Outer full" value={curve.outerFull} onChange={set("outerFull")} disabled={disabled} />
      <SliderRow label="Point 1 X" value={curve.p1x} onChange={set("p1x")} disabled={disabled} />
      <SliderRow label="Point 1 Y" value={curve.p1y} onChange={set("p1y")} disabled={disabled} />
      <SliderRow label="Point 2 X" value={curve.p2x} onChange={set("p2x")} disabled={disabled} />
      <SliderRow label="Point 2 Y" value={curve.p2y} onChange={set("p2y")} disabled={disabled} />
      <svg className="curve-preview" viewBox="0 0 100 100" aria-hidden="true">
        <path d="M0 100 L100 0" className="curve-diagonal" />
        <polyline points={`0,${100 - curve.innerDeadzone} ${curve.p1x},${100 - curve.p1y} ${curve.p2x},${100 - curve.p2y} ${curve.outerFull},0`} className="curve-line" />
      </svg>
    </article>
  );
}

type LiveInputDetail = { kind?: string; label?: string; down?: boolean; lx?: number; ly?: number; rx?: number; ry?: number };
type LivePadState = { buttons: Set<string>; ls: string | null; rs: string | null };
const STICK_DIR_NAMES = ["Up", "Up-Right", "Right", "Down-Right", "Down", "Down-Left", "Left", "Up-Left"];
const MAX_RECORDED_STEPS = 42;

function stickDirection(x: number, y: number, prefix: string): string | null {
  if (Math.hypot(x, y) < 0.5) return null;
  const deg = ((Math.atan2(x, -y) * 180) / Math.PI + 360) % 360;
  return `${prefix} ${STICK_DIR_NAMES[Math.round(deg / 45) % 8]}`;
}
function snap5(ms: number): number { return Math.max(5, Math.round(ms / 5) * 5); }
function liveLabels(state: LivePadState): string[] {
  const ordered = REMAP_BUTTONS.filter((b) => state.buttons.has(b));
  return [...ordered, ...(state.ls ? [state.ls] : []), ...(state.rs ? [state.rs] : [])];
}
// Standard Gamepad API button indices -> macro labels (fallback live source).
const GAMEPAD_BUTTON_LABELS: Record<number, string> = {
  0: "A", 1: "B", 2: "X", 3: "Y", 4: "LB", 5: "RB", 6: "LT", 7: "RT",
  8: "View", 9: "Menu", 10: "L3", 11: "R3", 12: "D-pad Up", 13: "D-pad Down", 14: "D-pad Left", 15: "D-pad Right",
};

type LiveTestEntry = { id: number; label: string; down: boolean; atMs: number; heldMs?: number };

function LiveTestPage({ finish, side }: { finish: ControllerFinish; side: ControllerSide }) {
  const [running, setRunning] = useState(true);
  const [showMs, setShowMs] = useState(true);
  const [entries, setEntries] = useState<LiveTestEntry[]>([]);
  const [pressed, setPressed] = useState<string[]>([]);
  const [axes, setAxes] = useState({ lx: 0, ly: 0, rx: 0, ry: 0 });
  const [elapsed, setElapsed] = useState(0);
  const [padSeen, setPadSeen] = useState(false);
  const [pressCount, setPressCount] = useState(0);
  const stateRef = useRef<LivePadState>({ buttons: new Set(), ls: null, rs: null });
  const downAtRef = useRef<Map<string, number>>(new Map());
  const startRef = useRef(performance.now());
  const pausedAtRef = useRef<number | null>(null);
  const lastNativeAtRef = useRef(0);
  const idRef = useRef(0);
  const runningRef = useRef(running);
  runningRef.current = running;

  function applyState(next: LivePadState) {
    if (!runningRef.current) return;
    const now = performance.now();
    const at = Math.round(now - startRef.current);
    const prevLabels = liveLabels(stateRef.current);
    const nextLabels = liveLabels(next);
    const added = nextLabels.filter((l) => !prevLabels.includes(l));
    const removed = prevLabels.filter((l) => !nextLabels.includes(l));
    if (added.length > 0 || removed.length > 0) {
      const fresh: LiveTestEntry[] = [];
      for (const label of removed) {
        const heldSince = downAtRef.current.get(label);
        fresh.push({ id: ++idRef.current, label, down: false, atMs: at, heldMs: heldSince != null ? Math.round(now - heldSince) : undefined });
        downAtRef.current.delete(label);
      }
      for (const label of added) {
        downAtRef.current.set(label, now);
        fresh.push({ id: ++idRef.current, label, down: true, atMs: at });
      }
      setEntries((prev) => [...fresh, ...prev].slice(0, 300));
      setPressCount((c) => c + added.length);
    }
    stateRef.current = next;
    setPressed(nextLabels);
  }

  // Native bridge: MainActivity forwards gamepad key/motion events as CustomEvents.
  useEffect(() => {
    const onLive = (event: Event) => {
      const d = (event as CustomEvent<LiveInputDetail>).detail;
      if (!d) return;
      setPadSeen(true);
      lastNativeAtRef.current = performance.now();
      const state: LivePadState = { buttons: new Set(stateRef.current.buttons), ls: stateRef.current.ls, rs: stateRef.current.rs };
      if (d.kind === "key" && d.label) {
        if (d.down) state.buttons.add(d.label); else state.buttons.delete(d.label);
      } else if (d.kind === "motion") {
        state.ls = stickDirection(d.lx ?? 0, d.ly ?? 0, "LS");
        state.rs = stickDirection(d.rx ?? 0, d.ry ?? 0, "RS");
        setAxes({ lx: d.lx ?? 0, ly: d.ly ?? 0, rx: d.rx ?? 0, ry: d.ry ?? 0 });
      } else {
        return;
      }
      applyState(state);
    };
    window.addEventListener("easyfk-live-input", onLive);
    return () => window.removeEventListener("easyfk-live-input", onLive);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Fallback live source: WebView Gamepad API polling (only when no native events arrive).
  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => {
      setElapsed(Math.round(performance.now() - startRef.current));
      if (performance.now() - lastNativeAtRef.current < 1500) return;
      try {
        const pads = navigator.getGamepads ? navigator.getGamepads() : [];
        const pad = Array.from(pads).find((p) => p && p.connected);
        if (!pad) return;
        setPadSeen(true);
        const buttons = new Set<string>();
        pad.buttons.forEach((b, i) => { const label = GAMEPAD_BUTTON_LABELS[i]; if (label && b.pressed) buttons.add(label); });
        setAxes({ lx: pad.axes[0] ?? 0, ly: pad.axes[1] ?? 0, rx: pad.axes[2] ?? 0, ry: pad.axes[3] ?? 0 });
        applyState({
          buttons,
          ls: stickDirection(pad.axes[0] ?? 0, pad.axes[1] ?? 0, "LS"),
          rs: stickDirection(pad.axes[2] ?? 0, pad.axes[3] ?? 0, "RS"),
        });
      } catch { /* Gamepad API unavailable in this WebView */ }
    }, 50);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running]);

  function toggleRunning() {
    if (running) {
      pausedAtRef.current = performance.now();
      setRunning(false);
    } else {
      if (pausedAtRef.current != null) startRef.current += performance.now() - pausedAtRef.current;
      pausedAtRef.current = null;
      setRunning(true);
    }
  }

  function clearLog() {
    setEntries([]);
    setPressCount(0);
    downAtRef.current.clear();
    stateRef.current = { buttons: new Set(), ls: null, rs: null };
    setPressed([]);
    startRef.current = performance.now();
    pausedAtRef.current = null;
    setElapsed(0);
  }

  return (
    <section className="live-workbench">
      <div className="live-hero">
        <img className="live-hero-img" src={CONTROLLER_ART[finish][side]} alt={`EasySMX X20 Pro ${finish} ${side} view`} draggable={false} />
        <p>{padSeen ? "Live input is arriving — every press and release is logged below." : "No live input yet. Pair the X20 Pro to this phone in Android Bluetooth settings as a Bluetooth gamepad (separate from EasyFK’s Connect button), turn it on, and press any button."}</p>
      </div>
      <div className="live-controls">
        <button className="button primary" onClick={toggleRunning}>{running ? "Pause" : "Resume"}</button>
        <button className="button quiet" onClick={clearLog}>Clear log</button>
        <label className="live-ms-toggle"><input type="checkbox" checked={showMs} onChange={(e) => setShowMs(e.currentTarget.checked)} /> Show ms timings</label>
        <span className="live-clock" aria-label="Elapsed test time">{showMs ? `${elapsed} ms` : `${(elapsed / 1000).toFixed(1)} s`}</span>
      </div>
      <details className="what-does"><summary>What this does</summary><p>This page only listens: it reads the live gamepad buttons and sticks your controller sends to Android and logs each press and release. Nothing is written to the controller. With “Show ms timings” on, every entry shows when it happened (ms since the log started or was cleared) and how long the button was held. Pause freezes the clock and the log; Clear empties it and restarts the clock at 0.</p></details>
      <div className="live-now">
        <span className="telemetry-label">HELD NOW</span>
        <div className="live-held">
          {pressed.length > 0 ? pressed.map((label) => <span key={label} className="live-chip">{label}</span>) : <small>Nothing held — press any button on the controller.</small>}
        </div>
        <small className="live-axes">LS ({axes.lx.toFixed(2)}, {axes.ly.toFixed(2)}) · RS ({axes.rx.toFixed(2)}, {axes.ry.toFixed(2)})</small>
      </div>
      <div className="live-stats"><span>{pressCount} press{pressCount === 1 ? "" : "es"}</span><span>{entries.length} event{entries.length === 1 ? "" : "s"}</span></div>
      <div className="live-log" role="log" aria-live="polite" aria-label="Button press log">
        {entries.length === 0 ? (
          <div className="live-empty">No presses logged yet{running ? "" : " (paused)"}. Press a button on the controller.</div>
        ) : entries.map((entry) => (
          <div key={entry.id} className={`live-entry ${entry.down ? "down" : "up"}`}>
            <span className="live-entry-icon" aria-hidden="true">{entry.down ? "↓" : "↑"}</span>
            <strong>{entry.label}</strong>
            <span>{entry.down ? "pressed" : "released"}</span>
            {showMs && <span className="live-ms">@{entry.atMs} ms{entry.heldMs != null ? ` · held ${entry.heldMs} ms` : ""}</span>}
          </div>
        ))}
      </div>
    </section>
  );
}

function StudioPage({ connected }: { connected: boolean }) {
  const [config, setConfig] = useState<StudioConfig>(defaultStudioConfig);
  const [loaded, setLoaded] = useState(false);
  const [busyAction, setBusyAction] = useState<"read" | "apply" | "">("");
  const [error, setError] = useState("");
  const [readErrors, setReadErrors] = useState<string[]>([]);
  const [report, setReport] = useState<ApplyReport | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [macroSlot, setMacroSlot] = useState(0);
  const [showCurves, setShowCurves] = useState(false);
  // Last non-zero vibration levels, restored when a channel is switched back on.
  const vibMemoryRef = useRef({ master: 100, leftGrip: 85, rightGrip: 85, leftTrigger: 75, rightTrigger: 75 });
  useEffect(() => {
    const m = vibMemoryRef.current;
    if (config.masterIntensityPct > 0) m.master = config.masterIntensityPct;
    if (config.leftGripPct > 0) m.leftGrip = config.leftGripPct;
    if (config.rightGripPct > 0) m.rightGrip = config.rightGripPct;
    if (config.leftTriggerPct > 0) m.leftTrigger = config.leftTriggerPct;
    if (config.rightTriggerPct > 0) m.rightTrigger = config.rightTriggerPct;
  }, [config.masterIntensityPct, config.leftGripPct, config.rightGripPct, config.leftTriggerPct, config.rightTriggerPct]);
  function toggleVibration(key: "master" | "leftGrip" | "rightGrip" | "leftTrigger" | "rightTrigger", current: number, on: boolean) {
    const field = ({ master: "masterIntensityPct", leftGrip: "leftGripPct", rightGrip: "rightGripPct", leftTrigger: "leftTriggerPct", rightTrigger: "rightTriggerPct" } as const)[key];
    const fallback = { master: 100, leftGrip: 85, rightGrip: 85, leftTrigger: 75, rightTrigger: 75 }[key];
    if (on) {
      patch({ [field]: vibMemoryRef.current[key] || fallback } as Partial<StudioConfig>);
    } else {
      if (current > 0) vibMemoryRef.current[key] = current;
      patch({ [field]: 0 } as Partial<StudioConfig>);
    }
  }
  const busy = busyAction !== "";
  const disabled = !connected || busy;

  function patch(partial: Partial<StudioConfig>) { setConfig((prev) => ({ ...prev, ...partial })); setReport(null); }

  // --- Local profiles (phone-only copies of the draft) + presets ---
  const PROFILE_KEY = "easyfk.profiles.v1";
  function loadProfiles(): Record<string, StudioConfig> {
    try { return JSON.parse(localStorage.getItem(PROFILE_KEY) ?? "{}") as Record<string, StudioConfig>; } catch { return {}; }
  }
  const [profiles, setProfiles] = useState<Record<string, StudioConfig>>(loadProfiles);
  const [profileName, setProfileName] = useState("");
  const [selectedProfile, setSelectedProfile] = useState("");
  const [profileMsg, setProfileMsg] = useState("");
  const [importText, setImportText] = useState("");
  const [showImport, setShowImport] = useState(false);
  const profileNames = Object.keys(profiles).sort();
  const effectiveProfile = profileNames.includes(selectedProfile) ? selectedProfile : (profileNames[0] ?? "");

  function persistProfiles(next: Record<string, StudioConfig>) {
    setProfiles(next);
    try { localStorage.setItem(PROFILE_KEY, JSON.stringify(next)); } catch { /* storage unavailable */ }
  }
  function saveProfile() {
    const name = profileName.trim();
    if (!name) { setProfileMsg("Type a profile name first, then tap Save profile."); return; }
    persistProfiles({ ...profiles, [name]: config });
    setSelectedProfile(name);
    setProfileMsg(`Saved profile “${name}” on this phone.`);
  }
  function applyDraftShape(incoming: StudioConfig) {
    const base = defaultStudioConfig();
    setConfig({ ...base, ...incoming, macros: base.macros.map((s, i) => incoming.macros?.[i] ?? s) });
    setReport(null);
  }
  function loadProfile() {
    const saved = profiles[effectiveProfile];
    if (!saved) return;
    applyDraftShape(saved);
    setProfileMsg(`Loaded “${effectiveProfile}” into the draft — tap Apply to controller to write it (nothing is written yet).`);
  }
  function deleteProfile() {
    if (!effectiveProfile) return;
    const next = { ...profiles };
    delete next[effectiveProfile];
    persistProfiles(next);
    setProfileMsg(`Deleted profile “${effectiveProfile}”.`);
  }
  async function exportProfile() {
    const json = JSON.stringify(config, null, 2);
    try {
      await navigator.clipboard.writeText(json);
      setProfileMsg("Config JSON copied to the clipboard.");
    } catch {
      setImportText(json);
      setShowImport(true);
      setProfileMsg("Clipboard unavailable — the JSON is shown below to copy manually.");
    }
  }
  function importProfile() {
    try {
      const parsed = JSON.parse(importText) as StudioConfig;
      if (typeof parsed !== "object" || parsed === null || !("remaps" in parsed)) throw new Error("not a Studio config");
      applyDraftShape(parsed);
      setShowImport(false);
      setImportText("");
      setProfileMsg("Imported config into the draft — tap Apply to controller to review and write it.");
    } catch {
      setProfileMsg("Import failed: that text is not a valid EasyFK Studio config JSON.");
    }
  }
  function ecoDraft() {
    patch({ masterIntensityPct: 0, leftGripPct: 0, rightGripPct: 0, leftTriggerPct: 0, rightTriggerPct: 0, rgbMode: "Off" });
  }
  function defaultsDraft() {
    setConfig(defaultStudioConfig());
    setReport(null);
  }

  async function readFromController() {
    setBusyAction("read"); setError(""); setReport(null);
    try {
      const result = await invoke<ControllerConfig>("read_controller_config");
      const { errors, ...rest } = result;
      const base = defaultStudioConfig();
      setConfig({ ...base, ...rest, macros: base.macros.map((slot, i) => rest.macros?.[i] ?? slot) });
      setReadErrors(errors ?? []);
      setLoaded(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally { setBusyAction(""); }
  }

  async function applyToController() {
    setBusyAction("apply"); setError("");
    try {
      const result = await invoke<ApplyReport>("apply_controller_config", { config });
      setReport(result);
      setConfirm(false); setConfirmed(false);
      // Refresh all fields from the controller's verified read-back values.
      try {
        const fresh = await invoke<ControllerConfig>("read_controller_config");
        const { errors, ...rest } = fresh;
        const base = defaultStudioConfig();
        setConfig({ ...base, ...rest, macros: base.macros.map((slot, i) => rest.macros?.[i] ?? slot) });
        setReadErrors(errors ?? []);
        setLoaded(true);
      } catch { /* keep the applied values visible if the refresh read fails */ }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally { setBusyAction(""); }
  }

  const slot = config.macros[macroSlot] ?? config.macros[0];
  function patchSlot(partial: Partial<MacroSlotConfig>) {
    setConfig((prev) => ({ ...prev, macros: prev.macros.map((s, i) => i === macroSlot ? { ...s, ...partial } : s) }));
    setReport(null);
  }
  function patchStep(index: number, partial: Partial<MacroStepConfig>) {
    if (!slot) return;
    patchSlot({ steps: slot.steps.map((s, i) => i === index ? { ...s, ...partial } : s) });
  }

  // --- Live macro recorder: captures physical presses on the paired gamepad ---
  const [recording, setRecording] = useState(false);
  const [recordAppend, setRecordAppend] = useState(false);
  const [liveNow, setLiveNow] = useState<string[]>([]);
  const [recSeconds, setRecSeconds] = useState(0);
  const [recStepCount, setRecStepCount] = useState(0);
  const [padStatus, setPadStatus] = useState("");
  const recRef = useRef<{
    slotIndex: number;
    baseSteps: MacroStepConfig[];
    steps: MacroStepConfig[];
    state: LivePadState;
    labels: string[];
    stepStart: number;
    startedAt: number;
    lastNativeAt: number;
    timer: number;
  } | null>(null);

  function setSlotSteps(slotIndex: number, steps: MacroStepConfig[]) {
    setConfig((prev) => ({ ...prev, macros: prev.macros.map((s, i) => i === slotIndex ? { ...s, steps } : s) }));
    setReport(null);
  }

  function previewRecSteps() {
    const rec = recRef.current;
    if (!rec) return;
    const pending: MacroStepConfig = { keys: rec.labels, durationMs: snap5(performance.now() - rec.stepStart), isPause: rec.labels.length === 0 };
    const showPending = rec.labels.length > 0 || rec.steps.length > 0;
    setSlotSteps(rec.slotIndex, [...rec.baseSteps, ...rec.steps, ...(showPending ? [pending] : [])]);
    setRecStepCount(rec.steps.length + (showPending ? 1 : 0));
  }

  function applyLiveState(next: LivePadState) {
    const rec = recRef.current;
    if (!rec) return;
    const labels = liveLabels(next);
    if (labels.join("+") === rec.labels.join("+")) { rec.state = next; return; }
    const now = performance.now();
    const prevLabels = rec.labels;
    if (prevLabels.length > 0 || rec.steps.length > 0) {
      rec.steps.push({ keys: prevLabels, durationMs: snap5(now - rec.stepStart), isPause: prevLabels.length === 0 });
      if (rec.steps.length > MAX_RECORDED_STEPS) rec.steps.length = MAX_RECORDED_STEPS;
    }
    rec.state = next;
    rec.labels = labels;
    rec.stepStart = now;
    setLiveNow(labels);
    previewRecSteps();
  }

  function startRecording() {
    if (recRef.current || !slot) return;
    const now = performance.now();
    const rec = {
      slotIndex: macroSlot,
      baseSteps: recordAppend ? [...slot.steps] : [],
      steps: [] as MacroStepConfig[],
      state: { buttons: new Set<string>(), ls: null, rs: null } as LivePadState,
      labels: [] as string[],
      stepStart: now,
      startedAt: now,
      lastNativeAt: 0,
      timer: 0,
    };
    recRef.current = rec;
    setRecording(true);
    setLiveNow([]);
    setRecStepCount(0);
    setRecSeconds(0);
    if (!recordAppend) setSlotSteps(macroSlot, []);
    rec.timer = window.setInterval(() => setRecSeconds(Math.floor((performance.now() - rec.startedAt) / 1000)), 200);
  }

  function stopRecording() {
    const rec = recRef.current;
    if (!rec) return;
    window.clearInterval(rec.timer);
    if (rec.labels.length > 0 && rec.steps.length < MAX_RECORDED_STEPS) {
      rec.steps.push({ keys: rec.labels, durationMs: snap5(performance.now() - rec.stepStart), isPause: false });
    }
    setSlotSteps(rec.slotIndex, [...rec.baseSteps, ...rec.steps]);
    setRecStepCount(rec.steps.length);
    recRef.current = null;
    setRecording(false);
    setLiveNow([]);
    setRecSeconds(0);
  }

  // Native bridge: MainActivity forwards gamepad key/motion events as CustomEvents.
  useEffect(() => {
    const onLive = (event: Event) => {
      const d = (event as CustomEvent<LiveInputDetail>).detail;
      if (!d) return;
      setPadStatus("Live gamepad input received — press Record, then play your sequence on the controller.");
      const rec = recRef.current;
      if (!rec) return;
      rec.lastNativeAt = performance.now();
      const state: LivePadState = { buttons: new Set(rec.state.buttons), ls: rec.state.ls, rs: rec.state.rs };
      if (d.kind === "key" && d.label) {
        if (d.down) state.buttons.add(d.label); else state.buttons.delete(d.label);
      } else if (d.kind === "motion") {
        state.ls = stickDirection(d.lx ?? 0, d.ly ?? 0, "LS");
        state.rs = stickDirection(d.rx ?? 0, d.ry ?? 0, "RS");
      } else {
        return;
      }
      applyLiveState(state);
    };
    window.addEventListener("easyfk-live-input", onLive);
    return () => window.removeEventListener("easyfk-live-input", onLive);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Fallback live source: WebView Gamepad API polling (used only when no native events arrive).
  useEffect(() => {
    if (!recording) return;
    const id = window.setInterval(() => {
      const rec = recRef.current;
      if (!rec || performance.now() - rec.lastNativeAt < 1500) return;
      try {
        const pads = navigator.getGamepads ? navigator.getGamepads() : [];
        const pad = Array.from(pads).find((p) => p && p.connected);
        if (!pad) return;
        const buttons = new Set<string>();
        pad.buttons.forEach((b, i) => { const label = GAMEPAD_BUTTON_LABELS[i]; if (label && b.pressed) buttons.add(label); });
        applyLiveState({
          buttons,
          ls: stickDirection(pad.axes[0] ?? 0, pad.axes[1] ?? 0, "LS"),
          rs: stickDirection(pad.axes[2] ?? 0, pad.axes[3] ?? 0, "RS"),
        });
      } catch { /* Gamepad API unavailable in this WebView */ }
    }, 50);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recording]);

  useEffect(() => {
    const check = () => {
      try {
        const pads = navigator.getGamepads ? navigator.getGamepads() : [];
        const pad = Array.from(pads).find((p) => p && p.connected);
        if (pad) setPadStatus(`Gamepad detected: ${pad.id.slice(0, 60)}`);
      } catch { /* ignore */ }
    };
    check();
    const id = window.setInterval(check, 1000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => () => {
    if (recRef.current) window.clearInterval(recRef.current.timer);
  }, []);

  return (
    <section className="studio-workbench">
      {!connected && <div className="inline-callout">Connect and verify your X20 Pro on the Overview tab before reading or writing Studio settings.</div>}
      <div className="studio-toolbar">
        <button className="button quiet" onClick={readFromController} disabled={disabled}>{busyAction === "read" ? "Reading…" : loaded ? "Re-read from controller" : "Read from controller"}</button>
        <button className="button primary" onClick={() => { setConfirmed(false); setConfirm(true); }} disabled={disabled}>Apply to controller</button>
      </div>
      <details className="what-does"><summary>What these buttons do</summary><p>Read from controller loads the X20 Pro’s current button assignments, curves, vibration, RGB, and M1–M6 macros over Bluetooth. Apply to controller re-reads each record on the pad, writes only changed sections, then reads them back and compares — success is reported only when every written section matches. Nothing is written until you confirm.</p></details>
      <article className="studio-card">
        <div className="studio-card-head"><h3>Profiles &amp; presets</h3></div>
        <p className="feature-intro">Profiles are copies of the draft saved only on this phone — loading or importing one changes the draft, never the controller, until you tap Apply. Presets only change the draft too.</p>
        <div className="profile-row">
          <input className="oc-input-like" type="text" value={profileName} onChange={(e) => setProfileName(e.currentTarget.value)} placeholder="Profile name" aria-label="Profile name" />
          <button className="button quiet" onClick={saveProfile}>Save profile</button>
        </div>
        {profileNames.length > 0 && (
          <div className="profile-row">
            <select className="oc-input-like" value={effectiveProfile} onChange={(e) => setSelectedProfile(e.currentTarget.value)} aria-label="Saved profile">
              {profileNames.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
            <button className="button quiet" onClick={loadProfile}>Load into draft</button>
            <button className="button quiet" onClick={deleteProfile}>Delete</button>
          </div>
        )}
        <div className="studio-toolbar">
          <button className="button quiet" onClick={ecoDraft}>Eco draft: motors 0 + LEDs off</button>
          <button className="button quiet" onClick={defaultsDraft}>Reset draft to defaults</button>
          <button className="button quiet" onClick={exportProfile}>Copy config JSON</button>
          <button className="button quiet" onClick={() => setShowImport((s) => !s)}>Import JSON…</button>
        </div>
        {showImport && (
          <div className="profile-import">
            <textarea className="profile-textarea" value={importText} onChange={(e) => setImportText(e.currentTarget.value)} placeholder="Paste an EasyFK Studio config JSON here…" aria-label="Import config JSON" />
            <button className="button primary" onClick={importProfile}>Import into draft</button>
          </div>
        )}
        {profileMsg && <p className="feature-intro" role="status">{profileMsg}</p>}
      </article>
      {busy && <div className="busy-line"><span className="spinner" />{busyAction === "read" ? "Reading configuration records from the controller…" : "Writing changed sections and verifying read-back. Keep the controller nearby and awake."}</div>}
      {error && <ErrorPanel message={error} />}
      {readErrors.length > 0 && <div className="error-panel" role="alert"><strong>Some records couldn’t be read — showing defaults for those</strong><ul className="error-fixes">{readErrors.map((item) => <li key={item}>{item}</li>)}</ul><p>How to fix: keep the controller awake and near the phone, then tap “Re-read from controller”. Sections listed here were not loaded from the pad, so applying without re-reading may overwrite them with the defaults shown. If one section keeps failing to read, note its name above when reporting the problem.</p></div>}
      {report && <div className="upload-success"><strong>{report.verifiedReadback ? "Applied and verified" : "Apply finished"}</strong><p>{report.summary}</p>{report.sectionsSkipped.length > 0 && <small>Skipped: {report.sectionsSkipped.join(", ")}</small>}</div>}

      <h2 className="studio-section-title">Buttons</h2>
      <article className="studio-card">
        <p className="feature-intro">Choose what each physical button sends. M1–M6 paddles are programmed in the Macros section, not here. Turbo per button: Manual rapid-fires while held, Auto keeps firing after one press, Off is normal.</p>
        <label className="fit-control">Turbo speed — shared by all turbo buttons
          <span className="turbo-speed-row">
            <input type="range" min={33} max={1000} step={1} value={turboMsFromHz(config.turboSpeedHz)} disabled={disabled} onChange={(e) => patch({ turboSpeedHz: turboHzFromMs(Number(e.currentTarget.value)) })} aria-label="Turbo speed in milliseconds between firings" />
            <strong>{turboMsFromHz(config.turboSpeedHz)} ms · {Math.min(30, Math.max(1, config.turboSpeedHz || 10))} Hz</strong>
          </span>
          <small>≈{turboMsFromHz(config.turboSpeedHz)} ms between firings. The pad stores one shared turbo rate (1–30 Hz); the per-button ms fields below set that same shared rate.</small>
        </label>
        <div className="remap-list">
          {REMAP_BUTTONS.map((source) => {
            const turboMode = config.turbo?.[source] ?? "off";
            const isTurboButton = TURBO_BUTTONS.includes(source);
            return (
              <div className="remap-row" key={source}>
                <span>{source}</span><span aria-hidden="true">→</span>
                <select value={config.remaps[source] ?? source} disabled={disabled} onChange={(e) => patch({ remaps: { ...config.remaps, [source]: e.currentTarget.value } })}>
                  {REMAP_BUTTONS.map((target) => <option key={target} value={target}>{target}</option>)}
                </select>
                {isTurboButton && (
                  <span className="remap-turbo">
                    <select value={turboMode} disabled={disabled} onChange={(e) => patch({ turbo: { ...config.turbo, [source]: e.currentTarget.value } })} aria-label={`${source} turbo mode`}>
                      <option value="off">Turbo off</option>
                      <option value="manual">Manual</option>
                      <option value="auto">Auto</option>
                    </select>
                    <input type="number" min={33} max={1000} step={1} value={turboMsFromHz(config.turboSpeedHz)} disabled={disabled || turboMode === "off"} onChange={(e) => patch({ turboSpeedHz: turboHzFromMs(Number(e.currentTarget.value)) })} aria-label={`${source} turbo interval in milliseconds (shared rate)`} />
                    <small>ms</small>
                  </span>
                )}
              </div>
            );
          })}
        </div>
        <button className="button quiet" disabled={disabled} onClick={() => { const r: Record<string, string> = {}; for (const b of REMAP_BUTTONS) r[b] = b; patch({ remaps: r }); }}>Reset buttons to defaults</button>
      </article>

      <h2 className="studio-section-title">Stick &amp; trigger curves</h2>
      <article className="studio-card">
        <p className="feature-intro">Curve editors live in their own window to keep this page short. Invert Y: {config.invertY ? "on" : "off"} · Swap sticks: {config.swapSticks ? "on" : "off"}. Edits made in the window stay in the draft when you close it — Apply writes them as usual.</p>
        <div className="studio-toolbar">
          <button className="button primary" onClick={() => setShowCurves(true)} disabled={disabled}>Open curves</button>
        </div>
      </article>

      <h2 className="studio-section-title">Vibration</h2>
      <article className="studio-card">
        <VibSliderRow label="Master intensity" value={config.masterIntensityPct} disabled={disabled} onChange={(v) => patch({ masterIntensityPct: v })} onToggle={(on) => toggleVibration("master", config.masterIntensityPct, on)} />
        <VibSliderRow label="Left grip motor" value={config.leftGripPct} disabled={disabled} onChange={(v) => patch({ leftGripPct: v })} onToggle={(on) => toggleVibration("leftGrip", config.leftGripPct, on)} />
        <VibSliderRow label="Right grip motor" value={config.rightGripPct} disabled={disabled} onChange={(v) => patch({ rightGripPct: v })} onToggle={(on) => toggleVibration("rightGrip", config.rightGripPct, on)} />
        <VibSliderRow label="Left trigger motor" value={config.leftTriggerPct} disabled={disabled} onChange={(v) => patch({ leftTriggerPct: v })} onToggle={(on) => toggleVibration("leftTrigger", config.leftTriggerPct, on)} />
        <VibSliderRow label="Right trigger motor" value={config.rightTriggerPct} disabled={disabled} onChange={(v) => patch({ rightTriggerPct: v })} onToggle={(on) => toggleVibration("rightTrigger", config.rightTriggerPct, on)} />
        <p className="feature-intro">Motor percentages set each channel’s rumble ceiling. The switch at the end of each row turns that motor on/off: off sets it to 0% (its slider disables), and switching back on restores the level it had. Master off zeroes every motor.</p>
      </article>

      <h2 className="studio-section-title">Sleep timer</h2>
      <article className="studio-card">
        <label className="fit-control">Idle auto-shutdown
          <select value={config.idleShutdownMinutes == null ? "never" : String(config.idleShutdownMinutes)} disabled={disabled} onChange={(e) => patch({ idleShutdownMinutes: e.currentTarget.value === "never" ? null : Number(e.currentTarget.value) })}>
            <option value="never">Never</option>
            {Array.from({ length: 30 }, (_, i) => i + 1).map((m) => <option key={m} value={m}>{m} min</option>)}
          </select>
        </label>
        <p className="feature-intro">The pad powers itself off after this many idle minutes (“Never” disables auto-shutdown). It lives in the same motor record as Vibration, so Apply writes both in one verified pass and reports “Vibration” and “Sleep timer” separately.</p>
      </article>


      <h2 className="studio-section-title">RGB lighting</h2>
      <article className="studio-card rgb-card">
        <label className="fit-control">Mode
          <select value={config.rgbMode} disabled={disabled} onChange={(e) => patch({ rgbMode: e.currentTarget.value })}>
            {["Off", "Rainbow", "Solid", "Breathe", "Cycle"].map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
        </label>
        <label className="fit-control">Color
          <span className="rgb-color-row">
            <input type="color" value={/^#[0-9a-fA-F]{6}$/.test(config.rgbColorHex) ? config.rgbColorHex : "#3D8BFF"} disabled={disabled} onChange={(e) => patch({ rgbColorHex: e.currentTarget.value.toUpperCase() })} />
            <input type="text" className="oc-input-like" value={config.rgbColorHex} disabled={disabled} onChange={(e) => patch({ rgbColorHex: e.currentTarget.value })} placeholder="#3D8BFF" />
          </span>
        </label>
        <SliderRow label="Brightness" value={config.rgbBrightness} disabled={disabled} onChange={(v) => patch({ rgbBrightness: v })} />
        <div className="rgb-swatch" aria-hidden="true" style={{ background: config.rgbMode === "Off" ? "#222" : config.rgbColorHex }} />
      </article>

      <h2 className="studio-section-title">Macros · M1–M6</h2>
      <article className="studio-card">
        <p className="feature-intro">Easiest way: use the live recorder below — press Record, play your sequence on the physical controller, then Stop. Steps appear with their timing and stay editable. Empty slots are left as they are on the controller — they are not cleared.</p>
        <div className="macro-tabs" role="tablist" aria-label="Macro slot">
          {config.macros.map((s, i) => <button key={s.slotName} role="tab" aria-selected={macroSlot === i} className={macroSlot === i ? "active" : ""} disabled={disabled || recording} onClick={() => setMacroSlot(i)}>{s.slotName}</button>)}
        </div>
        <div className="recorder-panel">
          <div className="recorder-status">
            <span className={`rec-dot ${recording ? "on" : ""}`} aria-hidden="true" />
            <strong>{recording ? `Recording ${slot?.slotName ?? ""}… ${recSeconds}s · ${recStepCount} step${recStepCount === 1 ? "" : "s"}` : `Live recorder for ${slot?.slotName ?? ""}`}</strong>
          </div>
          <p className="feature-intro">
            {padStatus || "No live gamepad input detected yet. First pair the X20 Pro to this phone in Android Bluetooth settings as a gamepad (separate from EasyFK’s Connect), switch it on, and press any button."}
          </p>
          {recording && <p className="rec-now" role="status">Now pressing: {liveNow.length > 0 ? liveNow.join(" + ") : "— (pause — let go of everything to add a pause)"}</p>}
          <div className="studio-checks recorder-checks">
            {!recording
              ? <button className="button primary" disabled={busy} onClick={startRecording}>● Record my presses</button>
              : <button className="button primary" disabled={busy} onClick={stopRecording}>■ Stop recording</button>}
            <label><input type="checkbox" checked={recordAppend} disabled={recording || busy} onChange={(e) => setRecordAppend(e.currentTarget.checked)} /> Append to existing steps</label>
          </div>
          <details className="what-does"><summary>How live recording works</summary><p>EasyFK listens to the Android gamepad input stream from your paired controller. While recording, every change in what you hold becomes a step: held buttons and stick directions become the step’s keys, and how long you held that combination becomes its duration. Letting go of everything records the gap as a pause step. Recording only changes the draft in the app — use Apply to controller (with its read-back check) to write it to the paddle. Up to 42 steps per recording.</p></details>
        </div>
        {slot && <>
          <div className="macro-settings">
            <label className="fit-control">Trigger mode
              <select value={slot.triggerMode} disabled={disabled || recording} onChange={(e) => patchSlot({ triggerMode: Number(e.currentTarget.value) })}>
                <option value={0}>Once</option>
                <option value={1}>Hold to loop</option>
              </select>
            </label>
            <label className="fit-control">Loop interval (ms)
              <input type="number" min={0} step={5} value={slot.loopIntervalMs} disabled={disabled || recording} onChange={(e) => patchSlot({ loopIntervalMs: Number(e.currentTarget.value) || 0 })} />
            </label>
          </div>
          {slot.steps.map((step, i) => (
            <div className="macro-step" key={i}>
              <span className="module-number">{String(i + 1).padStart(2, "0")}</span>
              <input type="text" className="oc-input-like" aria-label={`Step ${i + 1} keys`} placeholder="Keys, e.g. A, RT" disabled={disabled || step.isPause} value={step.keys.join(", ")} onChange={(e) => patchStep(i, { keys: e.currentTarget.value.split(",").map((k) => k.trim()).filter(Boolean), isPause: false })} />
              <input type="number" min={5} step={5} aria-label={`Step ${i + 1} duration ms`} className="macro-duration" disabled={disabled || recording} value={step.durationMs} onChange={(e) => patchStep(i, { durationMs: Number(e.currentTarget.value) || 5 })} />
              <label className="macro-pause"><input type="checkbox" checked={step.isPause} disabled={disabled || recording} onChange={(e) => patchStep(i, { isPause: e.currentTarget.checked, keys: e.currentTarget.checked ? [] : step.keys })} /> Pause</label>
              <button className="button quiet macro-remove" disabled={disabled || recording} onClick={() => patchSlot({ steps: slot.steps.filter((_, j) => j !== i) })}>Remove</button>
            </div>
          ))}
          {slot.steps.length === 0 && <p className="feature-intro">This slot is empty on the controller.</p>}
          <div className="studio-checks">
            <button className="button quiet" disabled={disabled || recording} onClick={() => patchSlot({ steps: [...slot.steps, { keys: ["A"], durationMs: 80, isPause: false }] })}>Add press step</button>
            <button className="button quiet" disabled={disabled || recording} onClick={() => patchSlot({ steps: [...slot.steps, { keys: [], durationMs: 50, isPause: true }] })}>Add pause step</button>
          </div>
        </>}
      </article>

      {showCurves && (
        <div className="modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) setShowCurves(false); }}>
          <section className="confirm-modal curves-modal" role="dialog" aria-modal="true" aria-labelledby="curves-title">
            <div className="section-label">STICK &amp; TRIGGER CURVES</div>
            <h2 id="curves-title">Stick &amp; trigger curves</h2>
            <p>Edits here stay in the Studio draft when you close this window — tap Apply to controller on the main page to write and verify them on the pad.</p>
            <div className="studio-grid">
              <CurveEditor title="Left stick" curve={config.leftStick} disabled={disabled} onChange={(c) => patch({ leftStick: c })} />
              <CurveEditor title="Right stick" curve={config.rightStick} disabled={disabled} onChange={(c) => patch({ rightStick: c })} />
              <CurveEditor title="Left trigger" curve={config.leftTrigger} disabled={disabled} onChange={(c) => patch({ leftTrigger: c })} />
              <CurveEditor title="Right trigger" curve={config.rightTrigger} disabled={disabled} onChange={(c) => patch({ rightTrigger: c })} />
            </div>
            <div className="studio-checks">
              <label><input type="checkbox" checked={config.invertY} disabled={disabled} onChange={(e) => patch({ invertY: e.currentTarget.checked })} /> Invert Y (both sticks)</label>
              <label><input type="checkbox" checked={config.swapSticks} disabled={disabled} onChange={(e) => patch({ swapSticks: e.currentTarget.checked })} /> Swap left/right sticks</label>
            </div>
            <div className="modal-actions"><button className="button primary" onClick={() => setShowCurves(false)}>Done</button></div>
          </section>
        </div>
      )}

      {confirm && <div className="modal-backdrop"><section className="confirm-modal" role="dialog" aria-modal="true" aria-labelledby="studio-confirm-title">
        <div className="section-label">BEFORE WRITING TO THE CONTROLLER</div>
        <h2 id="studio-confirm-title">Apply Studio settings?</h2>
        <p>EasyFK will re-read the X20 Pro identity and every configuration record, write only the sections that differ, then read each written section back and compare it. If a read-back does not match, the apply stops and reports the section. Firmware/bootloader commands are never sent.</p>
        <label className="confirm-check"><input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.currentTarget.checked)} /><span>The verified EasySMX X20 Pro is connected over Bluetooth and will stay nearby and awake during the apply.</span></label>
        <div className="modal-actions"><button className="button quiet" onClick={() => setConfirm(false)} disabled={busy}>Cancel</button><button className="button primary" onClick={applyToController} disabled={!confirmed || busy}>{busyAction === "apply" ? "Applying & verifying…" : "Apply verified settings"}</button></div>
      </section></div>}
    </section>
  );
}

type ScreenUsbDevice = { path: string; vendorId: number; productId: number; productName: string | null };
type ScreenUploadReport = { ok: boolean; path: string; chipMagic: string; flashId: string; bytesUploaded: number; crcVerified: boolean; message: string };

function ScreenPage() {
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
      setError("That image could not be decoded. Try a PNG, JPEG, or WebP file. HEIC/HEIF photos from some cameras aren’t supported by the in-app preview — convert that photo to JPEG first, then choose it again.");
      return;
    }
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

  return (
    <section className="screen-workbench">
      <div className="experimental-banner" role="note"><strong>EXPERIMENTAL</strong><span>LCD artwork transfer is unverified on physical hardware. Proceed only with an EasySMX X20 Pro and keep it connected throughout.</span></div>
      {error && <ErrorPanel message={error} />}
      <div className="screen-grid">
        <div className="screen-editor">
          <div className="section-label">ARTWORK EDITOR</div>
          <h2>Make a screen image</h2>
          <p className="feature-intro">Choose a still image. The editor fits it to the X20 Pro’s 160 × 80 color display before transfer.</p>
          <label className="file-picker">
            <input type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => loadArtwork(event.currentTarget.files?.[0])} />
            <span className="file-picker-plus">+</span>
            <span><strong>Choose image</strong><small>PNG, JPEG, or WebP · up to 20 MB</small></span>
          </label>
          <details className="what-does"><summary>What this does</summary><p>Loads one still image locally, resizes it to 160 × 80, and prepares the RGB565 data. It does not write to the controller.</p></details>
          <label className="fit-control">Image fit
            <select value={fit} onChange={(event) => { const nextFit = event.target.value as "cover" | "contain"; setFit(nextFit); if (sourceFile) loadArtwork(sourceFile, nextFit); }}>
              <option value="cover">Fill screen · crop edges</option>
              <option value="contain">Fit whole image · letterbox</option>
            </select>
          </label>
          <details className="what-does"><summary>What this does</summary><p>Fill screen crops the longer dimension so no blank bars remain. Fit whole image preserves the entire image and fills unused pixels with a dark background.</p></details>
          <div className="screen-preview-area">
            <div className="screen-preview-frame">
              {previewUrl ? <img src={previewUrl} alt="Prepared X20 Pro LCD artwork preview" /> : <div className="screen-empty"><span>160 × 80</span><small>Artwork preview</small></div>}
            </div>
            <div className="preview-caption"><span>LIVE PREVIEW</span><span>RGB565 · STILL</span></div>
          </div>
          <div className="screen-note">The image is packed and verified in Rust. This flow writes only the screen asset and its metadata; it does not flash controller firmware.</div>
        </div>

        <div className="usb-transfer-panel">
          <div className="section-label">USB-C OTG TRANSFER</div>
          <h2>Connect in white-flash mode</h2>
          <p className="feature-intro">Screen transfer is a USB serial operation, separate from the controller’s Bluetooth settings connection.</p>
          <ol className="usb-steps">
            <li><span>1</span><div><strong>Turn the controller off</strong><small>Disconnect any receiver or other USB host.</small></div></li>
            <li><span>2</span><div><strong>Connect the phone as USB host</strong><small>Use a data-capable USB-C OTG adapter and cable.</small></div></li>
            <li><span>3</span><div><strong>Enter white-flash mode</strong><small>Hold M while plugging in the controller; wait for its white screen.</small></div></li>
          </ol>
          <button className="button quiet scan-usb-button" onClick={scanUsb} disabled={scanning || uploading}>
            {scanning ? "Checking USB…" : "Find X20 Pro USB device"}<span aria-hidden="true">↻</span>
          </button>
          <details className="what-does"><summary>What this does</summary><p>Lists attached USB serial devices and keeps only the X20 Pro white-flash interface (VID:PID EEEF:268A). Scanning does not write or alter anything.</p></details>
          {devices.length > 0 && <label className="fit-control usb-select">X20 Pro screen interface
            <select value={selectedPath} onChange={(event) => setSelectedPath(event.target.value)}>
              {devices.map((device) => <option value={device.path} key={device.path}>{device.productName || "EasySMX X20 Pro white-flash interface"} · {device.path}</option>)}
            </select>
          </label>}
          {devices.length > 0 && <details className="what-does"><summary>What this does</summary><p>Selects the matching USB path. Before writing, Rust rechecks the VID/PID and validates the controller's LT165 chip and flash ID. Android asks for USB access when the transfer opens the device.</p></details>}
          {devices.length > 0 && <div className="usb-detected"><span className="usb-check">✓</span><div><strong>White-flash interface detected</strong><small>VID:PID EEEF:268A · USB permission is requested when upload starts.</small></div></div>}
          <button className="button primary upload-button" onClick={() => { setConfirmed(false); setConfirm(true); }} disabled={!rgba || !selectedPath || uploading}>
            {uploading ? "Transferring and verifying…" : "Prepare screen upload"}<span aria-hidden="true">→</span>
          </button>
          <details className="what-does"><summary>What this does</summary><p>Opens a final confirmation. No flash write begins until you check the white-flash/keep-connected box and choose Write screen artwork.</p></details>
          {uploading && <div className="busy-line"><span className="spinner" />Writing screen regions and checking flash CRC. Keep the cable connected.</div>}
          {report && <div className="upload-success"><strong>Screen artwork verified</strong><p>{report.message}</p><small>Chip {report.chipMagic} · Flash {report.flashId} · {report.bytesUploaded.toLocaleString()} bytes</small></div>}
        </div>
      </div>

      {confirm && <div className="modal-backdrop"><section className="confirm-modal" role="dialog" aria-modal="true" aria-labelledby="screen-confirm-title">
        <div className="section-label">EXPERIMENTAL · BEFORE WRITING FLASH</div>
        <h2 id="screen-confirm-title">Confirm X20 Pro screen transfer</h2>
        <p>This writes a still artwork asset and metadata to the X20 Pro screen flash. The app first verifies the X20 Pro chip and supported flash ID, then checks the written data with the controller’s CRC response.</p>
        <label className="confirm-check"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.currentTarget.checked)} /><span>I have the EasySMX X20 Pro in white-flash mode and will not unplug it during transfer.</span></label>
        <details className="what-does"><summary>What this confirmation means</summary><p>The checkbox is an acknowledgement only. Cancel closes this dialog without writing. Write screen artwork starts the verified LT165 asset and metadata transfer; firmware-update commands are not used.</p></details>
        <div className="modal-actions"><button className="button quiet" onClick={() => setConfirm(false)} disabled={uploading}>Cancel</button><button className="button primary" onClick={uploadArtwork} disabled={!confirmed || uploading}>{uploading ? "Transferring…" : "Write screen artwork"}</button></div>
      </section></div>}
    </section>
  );
}

function Vader5Page() {
  const [devices, setDevices] = useState<VaderUsbDevice[]>([]);
  const [selected, setSelected] = useState("");
  const [transport, setTransport] = useState<"cable" | "receiver">("cable");
  const [opened, setOpened] = useState(false);
  const [identity, setIdentity] = useState<VaderIdentity | null>(null);
  const [layout, setLayout] = useState<{ outputReportId: number; inputReportIds: number[]; descriptorParsed: boolean } | null>(null);
  const [firmwareInfo, setFirmwareInfo] = useState<VaderFirmwareUpdateInfo | null>(null);
  const [profileSlot, setProfileSlot] = useState(0);
  const [profileBackup, setProfileBackup] = useState<{ profileId: number; bytesHex: string; capturedAt: string; currentProfile: number; rawActiveProfile: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const bridge = window.EasyFkVaderUsb;

  function scan() {
    setError(""); setMessage("");
    if (!bridge) { setError("USB-HID bridge is available in the Android app only."); return; }
    try {
      const found = JSON.parse(bridge.listDevices()) as VaderUsbDevice[];
      setDevices(found);
      if (found.length > 0 && !found.some((d) => d.deviceName === selected)) setSelected(found[0].deviceName);
      if (found.length === 0) setMessage("No Flydigi USB interface found. Connect the controller by USB-C cable or connect its 2.4 GHz receiver through an OTG adapter, then scan again.");
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }

  useEffect(() => { scan(); }, []);

  async function readIdentity(deviceName: string, outputReportId: number, inputReportIds: number[], unnumberedLegacy: boolean) {
    if (!bridge) throw new Error("USB-HID bridge is unavailable.");
    const readUntil = async (protocol: "legacy-7.1" | "gpa6-7.2", unnumbered: boolean): Promise<VaderIdentity | null> => {
      for (let i = 0; i < 12; i++) {
        const response = JSON.parse(bridge.readReport(deviceName, 180, unnumbered)) as { timeout?: boolean; reportHex?: string; error?: string };
        if (response.error) throw new Error(response.error);
        if (response.reportHex) {
          const parsed = await invoke<VaderIdentity | null>("parse_vader_identity", {
            report: hexToBytes(response.reportHex), protocol, unnumberedLegacy: unnumbered, inputReportIds,
          });
          if (parsed) return parsed;
        }
      }
      return null;
    };
    const legacy = await invoke<number[]>("build_vader_legacy_info_query");
    const legacyWrite = JSON.parse(bridge.writeReport(deviceName, legacy.map((b) => b.toString(16).padStart(2, "0")).join(""), unnumberedLegacy)) as { error?: string };
    if (legacyWrite.error) throw new Error(legacyWrite.error);
    const legacyResult = await readUntil("legacy-7.1", unnumberedLegacy);
    if (legacyResult) return legacyResult;

    // GPA6 command 1 is checksummed and uses the report ID from the attached
    // interface descriptor, rather than assuming the legacy 0x03/0x04 pair.
    const gpaFrame = await invoke<number[]>("build_vader_gpa6_info_query", { outputReportId });
    const gpaWrite = JSON.parse(bridge.writeReport(deviceName, gpaFrame.map((b) => b.toString(16).padStart(2, "0")).join(""), false)) as { error?: string };
    if (gpaWrite.error) throw new Error(gpaWrite.error);
    const gpaResult = await readUntil("gpa6-7.2", false);
    if (gpaResult) return gpaResult;
    throw new Error("No Vader identity reply. Wake the controller, check cable/receiver mode, and retry. Unknown firmware/protocol combinations stay read-only.");
  }

  async function connect() {
    if (!bridge || !selected) return;
    setBusy(true); setError(""); setMessage("Requesting Android USB permission…");
    try {
      let hasPermission = bridge.hasPermission(selected);
      if (!hasPermission) {
        const permission = JSON.parse(bridge.requestPermission(selected)) as { granted?: boolean; error?: string };
        if (permission.error) throw new Error(permission.error);
        setMessage("Approve the Android USB access prompt. Waiting for approval…");
        for (let i = 0; i < 60 && !hasPermission; i++) {
          await new Promise((resolve) => window.setTimeout(resolve, 500));
          hasPermission = bridge.hasPermission(selected);
        }
        if (!hasPermission) throw new Error("USB permission was not granted. Tap Connect again and approve the Android prompt.");
      }
      const openedResult = JSON.parse(bridge.openDevice(selected)) as { opened?: boolean; error?: string; outputReportId?: number; inputReportIds?: number[]; descriptorParsed?: boolean };
      if (openedResult.error || !openedResult.opened) throw new Error(openedResult.error ?? "Could not open the selected USB device.");
      const reportLayout = { outputReportId: openedResult.outputReportId ?? 3, inputReportIds: openedResult.inputReportIds ?? [4], descriptorParsed: !!openedResult.descriptorParsed };
      setLayout(reportLayout);
      setOpened(true);
      setMessage("USB open. Reading controller identity and firmware…");
      const result = await readIdentity(selected, reportLayout.outputReportId, reportLayout.inputReportIds, transport === "receiver");
      if (![130, 144, 145].includes(result.deviceType)) throw new Error(`Flydigi answered as DeviceType ${result.deviceType}; this app only accepts Vader 5 Pro editions.`);
      setIdentity(result);
      setFirmwareInfo(null);
      setMessage(`Verified ${result.model} over USB (${result.protocol === "legacy-7.1" ? "legacy" : "GPA6"} protocol).`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setMessage("");
    } finally { setBusy(false); }
  }

  function disconnect() {
    if (bridge && selected) bridge.closeDevice(selected);
    setOpened(false); setIdentity(null); setLayout(null); setFirmwareInfo(null); setProfileBackup(null);
    setMessage("USB session closed.");
  }

  function legacyPacket(command: number, payload: number[] = []) {
    if (payload.length > 24) throw new Error("Legacy command payload is too large.");
    const packet = new Array<number>(32).fill(0);
    packet[0] = 3; packet[1] = 0x5a; packet[2] = 0xa5; packet[3] = command;
    packet[4] = payload.length + 2;
    payload.forEach((byte, i) => { packet[5 + i] = byte & 0xff; });
    packet[3 + packet[4]] = packet.slice(3, 3 + packet[4]).reduce((sum, byte) => sum + byte, 0) & 0xff;
    return packet;
  }

  function normalizeLegacyReport(hex: string) {
    const bytes = hexToBytes(hex);
    if (transport === "receiver" && bytes.length === 32 && bytes[0] === 0x5a) return [0x04, ...bytes];
    return bytes;
  }

  async function sendLegacyAndWait(command: number, payload: number[] = [], timeoutMs = 2000) {
    if (!bridge || !selected) throw new Error("Vader USB connection is not open.");
    const packet = legacyPacket(command, payload);
    const write = JSON.parse(bridge.writeReport(selected, packet.map((b) => b.toString(16).padStart(2, "0")).join(""), transport === "receiver")) as { error?: string };
    if (write.error) throw new Error(write.error);
    const deadline = performance.now() + timeoutMs;
    while (performance.now() < deadline) {
      const read = JSON.parse(bridge.readReport(selected, 60, transport === "receiver")) as { timeout?: boolean; reportHex?: string; error?: string };
      if (read.error) throw new Error(read.error);
      if (!read.reportHex) continue;
      const bytes = normalizeLegacyReport(read.reportHex);
      if (bytes.length >= 7 && bytes[0] === 0x04 && bytes[1] === 0x5a && bytes[2] === 0xa5 && bytes[3] === command) return bytes;
    }
    throw new Error(`Timed out waiting for Flydigi reply to command 0x${command.toString(16)}.`);
  }

  async function backupLegacyProfile() {
    if (!identity || identity.protocol !== "legacy-7.1" || !opened) {
      setError("Profile backup is currently enabled for identified legacy 7.1.x firmware only.");
      return;
    }
    setBusy(true); setError(""); setMessage("Reading active profile status…"); setProfileBackup(null);
    let rawActive: number | null = null;
    try {
      const status = await sendLegacyAndWait(161, [], 2500);
      rawActive = status[6];
      if (rawActive > 7) throw new Error(`Unexpected active profile id ${rawActive}; stopping before selecting a profile.`);
      const currentProfile = rawActive >= 4 ? rawActive - 4 : rawActive;
      const collected = new Map<number, number[]>();
      let total: number | null = null;
      let idle = 0;
      const request = legacyPacket(163, [profileSlot, 20]);
      const wr = JSON.parse(bridge!.writeReport(selected, request.map((b) => b.toString(16).padStart(2, "0")).join(""), transport === "receiver")) as { error?: string };
      if (wr.error) throw new Error(wr.error);
      setMessage(`Reading profile ${profileSlot + 1}… the controller temporarily selects it, then EasyFK restores the profile that was active before the read.`);
      for (let i = 0; i < 450; i++) {
        const response = JSON.parse(bridge!.readReport(selected, 80, transport === "receiver")) as { timeout?: boolean; reportHex?: string; error?: string };
        if (response.error) throw new Error(response.error);
        if (!response.reportHex) {
          idle++;
          if (total != null && collected.size === total) break;
          if (idle > 30) break;
          continue;
        }
        idle = 0;
        const packet = normalizeLegacyReport(response.reportHex);
        if (packet.length < 27 || packet[0] !== 4 || packet[1] !== 0x5a || packet[2] !== 0xa5 || packet[3] !== 163) continue;
        const packetTotal = packet[4]; const index = packet[5]; const slot = packet[6];
        if (packetTotal === 0 || packetTotal > 160 || index >= packetTotal || ![profileSlot, profileSlot + 4].includes(slot)) continue;
        if (total == null) total = packetTotal;
        if (packetTotal !== total) continue;
        collected.set(index, packet.slice(7, 27));
        if (collected.size === total) break;
      }
      if (total == null || collected.size !== total) throw new Error(`Profile read incomplete (${collected.size}/${total ?? "?"} packets). No backup saved.`);
      const blob: number[] = [];
      for (let i = 0; i < total; i++) blob.push(...(collected.get(i) ?? []));
      const raw = blob.slice(0, total * 20);
      let restoreError = "";
      try { await sendLegacyAndWait(162, [rawActive], 3000); }
      catch (e) { restoreError = e instanceof Error ? e.message : String(e); }
      if (restoreError) throw new Error(`Backup read finished, but restoring the previously active profile was not confirmed: ${restoreError}. Keep the controller awake and verify the active profile before playing.`);
      const backup = { profileId: profileSlot, bytesHex: raw.map((b) => b.toString(16).padStart(2, "0")).join(""), capturedAt: new Date().toISOString(), currentProfile, rawActiveProfile: rawActive };
      setProfileBackup(backup);
      setMessage(`Read ${raw.length} bytes from profile ${profileSlot + 1}; restored the previously active profile ${currentProfile + 1}.`);
    } catch (e) {
      if (rawActive != null) {
        try { await sendLegacyAndWait(162, [rawActive], 3000); } catch { /* the primary error includes failure; user must verify */ }
      }
      setError(e instanceof Error ? e.message : String(e));
      setMessage("");
    } finally { setBusy(false); }
  }

  function downloadProfileBackup() {
    if (!profileBackup) return;
    const payload = { format: "easyfk-vader5-profile-backup", version: 1, deviceType: identity?.deviceType, model: identity?.model, protocol: identity?.protocol, firmware: identity?.firmware, profileId: profileBackup.profileId, rawActiveProfile: profileBackup.rawActiveProfile, capturedAt: profileBackup.capturedAt, blobHex: profileBackup.bytesHex };
    const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }));
    const a = document.createElement("a"); a.href = url; a.download = `Vader5-profile-${profileBackup.profileId + 1}-${profileBackup.capturedAt.slice(0, 10)}.json`; a.click(); URL.revokeObjectURL(url);
  }

  async function checkFirmware() {
    if (!identity) return;
    const main = identity.firmware.Main;
    if (!main) { setError("Main firmware version was not reported by the controller."); return; }
    setBusy(true); setError(""); setFirmwareInfo(null);
    try {
      const info = await invoke<VaderFirmwareUpdateInfo>("check_vader5_firmware_update", { deviceType: identity.deviceType, currentVersion: main });
      setFirmwareInfo(info);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  return (
    <section className="vader-page">
      <div className="notice-panel"><span className="notice-symbol">i</span><div><strong>USB configuration only</strong><p>Flydigi’s configuration interface is available over a USB-C data cable or 2.4 GHz receiver, not Bluetooth. Connect only one Flydigi USB device at a time. Initial support identifies hardware and reads firmware; settings remain read-only until the firmware dialect and stored-profile backup are verified.</p></div></div>
      <article className="feature-page">
        <div className="section-label">FLYDIGI VADER 5 PRO</div>
        <h2>Connect by USB</h2>
        <p className="feature-intro">Plug in the controller by USB-C, or plug its 2.4 GHz receiver into the phone with an OTG adapter. Bluetooth pairing is for gameplay only; it does not expose the configuration interface.</p>
        <div className="vader-controls">
          <label className="fit-control">Connection
            <select value={transport} disabled={busy || opened} onChange={(e) => setTransport(e.currentTarget.value as "cable" | "receiver")}>
              <option value="cable">USB-C data cable</option><option value="receiver">2.4 GHz receiver via OTG</option>
            </select>
          </label>
          <button className="button quiet" disabled={busy || opened} onClick={scan}>Scan USB</button>
          <label className="fit-control">Flydigi USB device
            <select value={selected} disabled={busy || opened || devices.length === 0} onChange={(e) => setSelected(e.currentTarget.value)}>
              {devices.length === 0 ? <option value="">No Flydigi HID devices found</option> : devices.map((d) => <option key={d.deviceName} value={d.deviceName}>{d.product || d.manufacturer || "Flydigi Vader 5 Pro"} · {d.deviceName}{d.permissionGranted ? " · permission granted" : ""}</option>)}
            </select>
          </label>
          {!opened ? <button className="button primary" disabled={busy || !selected} onClick={connect}>{busy ? "Connecting…" : "Connect & identify"}</button> : <button className="button quiet" disabled={busy} onClick={disconnect}>Disconnect USB</button>}
        </div>
        <details className="what-does"><summary>What this does</summary><p>Scan lists only the Flydigi USB product family (VID:PID 37D7:2401). Connect asks Android for USB permission, opens the HID interface, and sends only the read-only identity request. It does not modify controller settings or firmware.</p></details>
        {busy && <div className="busy-line"><span className="spinner" />{message || "Working…"}</div>}
        {error && <ErrorPanel message={error} />}
        {!busy && message && <p className="vader-message" role="status">{message}</p>}
      </article>
      {identity && (
        <>
          <section className="telemetry-grid vader-identity-grid" aria-label="Vader controller information">
            <article className="telemetry-card"><span className="telemetry-label">MODEL</span><strong>{identity.model}</strong><small>DeviceType {identity.deviceType} · {identity.protocol === "legacy-7.1" ? "Legacy protocol 7.1.x" : "GPA6 protocol 7.2.x"}</small></article>
            <article className="telemetry-card"><span className="telemetry-label">CONNECTION</span><strong>{identity.connectType}</strong><small>Android USB host · interface report layout {layout?.descriptorParsed ? "parsed" : "fallback"}</small></article>
            <article className="telemetry-card"><span className="telemetry-label">BATTERY</span><strong>{identity.charging ? "Charging" : identity.batteryLevel === 6 ? "Charging" : `${identity.batteryLevel}/5`}</strong><small>Read-only status</small></article>
            {Object.entries(identity.firmware).map(([name, version]) => <article className="telemetry-card" key={name}><span className="telemetry-label">{name.toUpperCase()} FIRMWARE</span><strong>{version ?? "—"}</strong><small>{version ? "Reported by controller" : "Not present"}</small></article>)}
          </section>
          {error && <ErrorPanel message={error} />}
          <article className="feature-page">
            <div className="section-label">ON-CONTROLLER PROFILES</div>
            <h2>Read-only profile backup</h2>
            <p className="feature-intro">Legacy 7.1.x profile reads temporarily select the profile on the controller. EasyFK records the previously active slot and restores it after reading; if restore cannot be confirmed, the UI tells you to verify the active profile before playing. This button never writes profile data.</p>
            <div className="vader-controls">
              <label className="fit-control">Profile slot
                <select value={profileSlot} disabled={busy || identity.protocol !== "legacy-7.1"} onChange={(e) => setProfileSlot(Number(e.currentTarget.value))}>
                  {[0, 1, 2, 3].map((slot) => <option key={slot} value={slot}>Profile {slot + 1}</option>)}
                </select>
              </label>
              <button className="button primary" disabled={busy || identity.protocol !== "legacy-7.1"} onClick={backupLegacyProfile}>{busy ? "Reading…" : "Read profile backup"}</button>
              {profileBackup && <button className="button quiet" disabled={busy} onClick={downloadProfileBackup}>Download JSON backup</button>}
            </div>
            {profileBackup && <div className="upload-success"><strong>Profile {profileBackup.profileId + 1} backed up</strong><p>{Math.floor(profileBackup.bytesHex.length / 2)} bytes captured at {profileBackup.capturedAt}.</p><small>Raw firmware data is preserved in the JSON file; this first Vader build does not edit or restore it yet.</small></div>}
            {identity.protocol === "gpa6-7.2" && <div className="inline-callout">GPA6 7.2.x identity is verified, but its profile backup/editor is not enabled yet. No read or write commands beyond identity were sent.</div>}
          </article>
          <article className="feature-page vader-firmware-card">
            <div className="section-label">FIRMWARE</div>
            <h2>Version check &amp; update</h2>
            <p className="feature-intro">Check Flydigi’s official catalog for the Main-chip firmware. The result is read-only; EasyFK does not yet flash firmware. Vader updates may involve Main, RF, SI, and receiver chips in a required order, so an interrupted or mismatched update can brick the controller. We’ll only enable in-app flashing after its full image validation and recovery path are verified.</p>
            <button className="button primary" disabled={busy || !identity.firmware.Main} onClick={checkFirmware}>{busy ? "Checking…" : "Check latest firmware"}</button>
            {firmwareInfo && <div className={firmwareInfo.updateAvailable ? "firmware-update-note" : "upload-success"}>
              <strong>{firmwareInfo.updateAvailable ? `Update available: ${firmwareInfo.latestVersion}` : firmwareInfo.latestVersion ? "Firmware is current" : "No update listed"}</strong>
              <p>{firmwareInfo.message}</p>
              {firmwareInfo.releaseNotes && <small>{firmwareInfo.releaseNotes}</small>}
              {firmwareInfo.downloadUrl && <p><a href={firmwareInfo.downloadUrl} target="_blank" rel="noreferrer">Open official firmware package</a></p>}
              {firmwareInfo.updateAvailable && <small>Do not flash the file manually from this link. Use Flydigi Space Station until EasyFK’s validated in-app update flow is available.</small>}
            </div>}
          </article>
        </>
      )}
      <details className="what-does"><summary>Compatibility and current limits</summary><p>Vader 5 Pro firmware 7.1.x uses the legacy profile protocol; 7.2.2.8 uses a separate GPA6 protocol and mapping format. EasyFK refuses unknown versions and will not write to the pad until its protocol is identified and a byte-exact backup path exists. Firmware flashing is not enabled yet.</p></details>
    </section>
  );
}

function DevicePage({ status, connected }: { status: ControllerStatus; connected: boolean }) {
  const rows = [
    ["Model", status.model ?? "Not connected"],
    ["Connection", connected ? "Bluetooth Low Energy" : "—"],
    ["Address", status.address ?? "—"],
    ["Firmware", status.firmware ?? "—"],
    ["Battery", status.batteryPercent != null ? `${status.batteryPercent}%${status.charging ? " · Charging" : ""}` : status.batteryLevel == null ? "Not available" : `${status.batteryLevel * 25}% (4-step gauge)${status.charging ? " · Charging" : ""}`],
  ];
  return (
    <div className="device-stack">
      <section className="feature-page">
        <div className="section-label">DEVICE INFORMATION</div>
        <h2>Connection details</h2>
        <p className="feature-intro">The app only accepts the X20 Pro identity response. Other KeyLinker devices are rejected.</p>
        <div className="detail-list">{rows.map(([label, value]) => <div className="detail-row" key={label}><span>{label}</span><strong>{value}</strong></div>)}</div>
        <div className="inline-callout">Firmware update and bootloader commands are deliberately blocked. BLE Studio writes are read-back verified in-app; physical-device behaviour still needs on-device confirmation. USB screen transfer remains EXPERIMENTAL.</div>
      </section>
      <section className="credits-panel">
        <div className="section-label">ABOUT & LEGAL</div>
        <h2>EasyFK <span>by NanzLab</span></h2>
        <p>EasyFK is free software licensed under <strong>GNU GPL version 3 or later</strong>. It is provided without warranty. You may redistribute and modify it under the terms of that license.</p>
        <div className="credit-list">
          <div><strong>NanzLab</strong><small>EasyFK Android app, X20 Pro integration, and UI.</small></div>
          <div><strong>Amjad AAYD · Voltgeist</strong><small>Upstream KeyLinker and LT165 protocol research, plus the X20 Pro product artwork and wallpaper used in this app; GPL-3.0-or-later.</small></div>
          <div><strong>Mikalai Kaliaha · OpenFlydigi</strong><small>Vader 5 Pro USB-HID identification and firmware field reference; MIT source and CC0 protocol documentation. See bundled OpenFlydigi notice.</small></div>
          <div><strong>MnlPhlp</strong><small>tauri-plugin-blec · MIT OR Apache-2.0.</small></div>
          <div><strong>s00d</strong><small>tauri-plugin-serialplugin 4.0.0 · Apache-2.0 OR MIT; android-usb-serial · Apache-2.0 OR MIT.</small></div>
          <div><strong>Tauri, React, Vite, and TypeScript contributors</strong><small>See the bundled third-party notices for component-by-component license details.</small></div>
        </div>
        <div className="license-links">
          <a className="button quiet" href="/licenses/GPL-3.0.txt">GPL-3.0-or-later</a>
          <a className="button quiet" href="/licenses/THIRD_PARTY.md">Credits & license inventory</a>
          <a className="button quiet" href="/licenses/NOTICE.txt">Project notice</a>
          <a className="button quiet" href="/licenses/Apache-2.0.txt">Apache-2.0</a>
          <a className="button quiet" href="/licenses/MIT.txt">MIT</a>
          <a className="button quiet" href="/licenses/MPL-2.0.txt">MPL-2.0</a>
          <a className="button quiet" href="/licenses/NOTICE-android-usb-serial.txt">USB serial notice</a>
        </div>
        <p className="legal-note">EasyFK is an independent, unofficial project—not affiliated with or endorsed by EasySMX or Voltgeist. Product and project names are used only for identification; trademarks belong to their owners.</p>
      </section>
    </div>
  );
}

export default App;
