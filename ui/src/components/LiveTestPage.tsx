import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { CONTROLLER_ART, GAMEPAD_BUTTON_LABELS, VADER_ART, liveLabels, stickDirection } from "../types";
import type { ControllerFinish, ControllerSide, LiveInputDetail, LivePadState } from "../types";
import { PauseIcon, PlayIcon } from "./Icons";

type LiveTestEntry = { id: number; label: string; down: boolean; atMs: number; heldMs?: number };

const KEYCAP_DIR_ANGLES: Record<string, number> = {
  Up: 0,
  "Up-Right": 45,
  Right: 90,
  "Down-Right": 135,
  Down: 180,
  "Down-Left": 225,
  Left: 270,
  "Up-Left": 315,
};

function dirTransform(dir: string): string {
  return `rotate(${KEYCAP_DIR_ANGLES[dir] ?? 0} 12 12)`;
}

function SystemGlyph({ label }: { label: string }) {
  if (label === "View") {
    return (
      <svg className="keycap-svg" viewBox="0 0 24 24" aria-hidden="true">
        <rect x="4" y="6" width="11" height="9" rx="2" />
        <rect x="9" y="10" width="11" height="9" rx="2" />
      </svg>
    );
  }
  if (label === "Menu") {
    return (
      <svg className="keycap-svg" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M5 7h14M5 12h14M5 17h14" />
      </svg>
    );
  }
  if (label === "Home") {
    return (
      <svg className="keycap-svg" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4 11.5 12 4l8 7.5" />
        <path d="M6.5 10.5V20h11v-9.5" />
      </svg>
    );
  }
  if (label === "Capture") {
    return (
      <svg className="keycap-svg" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2" />
        <circle cx="12" cy="12" r="3" />
      </svg>
    );
  }
  return (
    <svg className="keycap-svg" viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="8" />
      <path d="m12 5.5 1.7 4.3 4.3 1.7-4.3 1.7L12 17.5l-1.7-4.3L6 11.5l4.3-1.7z" />
    </svg>
  );
}

function Keycap({ label, held = false }: { label: string; held?: boolean }) {
  const stickMatch = /^(LS|RS) (.+)$/.exec(label);
  const faceTone = ({ A: "a", B: "b", X: "x", Y: "y" } as Record<string, string>)[label];
  const isDpad = label.startsWith("D-pad ");
  const isSystem = ["View", "Menu", "Home", "Capture", "Guide"].includes(label);
  const kind = faceTone
    ? "face"
    : stickMatch
      ? "stick"
      : label === "LB" || label === "RB"
        ? "shoulder"
        : label === "LT" || label === "RT"
          ? "trigger"
          : isDpad
            ? "dpad"
            : label === "L3" || label === "R3"
              ? "stick-click"
              : isSystem
                ? "system"
                : "generic";

  let glyph: ReactNode;
  if (kind === "dpad") {
    const dir = label.replace(/^D-pad\s+/, "");
    glyph = (
      <svg className="keycap-svg" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 3v18M3 12h18" className="keycap-dpad-cross" />
        <g transform={dirTransform(dir)}>
          <path d="M12 4l6 6h-4v9h-4v-9H6z" fill="currentColor" stroke="none" />
        </g>
      </svg>
    );
  } else if (kind === "stick" && stickMatch) {
    glyph = (
      <>
        <svg className="keycap-svg keycap-stick-svg" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="9" className="keycap-stick-ring" />
          <g transform={dirTransform(stickMatch[2])}>
            <circle cx="12" cy="7" r="3.6" fill="currentColor" stroke="none" />
            <path d="M12 2.2l2 2.8h-4z" fill="currentColor" stroke="none" />
          </g>
        </svg>
        <span className="keycap-stick-tag" aria-hidden="true">{stickMatch[1]}</span>
      </>
    );
  } else if (kind === "system") {
    glyph = <SystemGlyph label={label} />;
  } else if (kind === "generic") {
    glyph = <span className="keycap-text" aria-hidden="true">{label}</span>;
  } else {
    glyph = <span className="keycap-letter" aria-hidden="true">{label}</span>;
  }

  return (
    <span
      className={`keycap keycap-${kind}${faceTone ? ` keycap-face-${faceTone}` : ""}${held ? " is-held" : ""}`}
      role="img"
      aria-label={label}
      title={label}
    >
      {glyph}
    </span>
  );
}

function EntryArrow({ down }: { down: boolean }) {
  return (
    <svg className="live-entry-arrow-svg" viewBox="0 0 24 24" aria-hidden="true">
      <path d={down ? "M12 4v16M6 14l6 6 6-6" : "M12 20V4M6 10l6-6 6 6"} />
    </svg>
  );
}

function Radar({ label, x, y }: { label: string; x: number; y: number }) {
  const clamp = (v: number) => Math.min(1, Math.max(-1, Number.isFinite(v) ? v : 0));
  let cx = clamp(x); let cy = clamp(y);
  const mag = Math.hypot(cx, cy);
  if (mag > 1) { cx /= mag; cy /= mag; }
  return (
    <div className="radar-card">
      <div className="radar-head"><span>{label}</span><strong className="numeric">({cx.toFixed(2)}, {cy.toFixed(2)})</strong></div>
      <div className="radar" aria-hidden="true">
        <span className="radar-cross-h" /><span className="radar-cross-v" />
        <span className="radar-ring" />
        <span className="radar-dot" style={{ left: `${50 + cx * 42}%`, top: `${50 + cy * 42}%` }} />
      </div>
    </div>
  );
}

export default function LiveTestPage({ controller, finish, side }: { controller: "x20" | "vader"; finish: ControllerFinish; side: ControllerSide }) {
  const [running, setRunning] = useState(true);
  const [showMs, setShowMs] = useState(true);
  const [showArt, setShowArt] = useState(false);
  const [entries, setEntries] = useState<LiveTestEntry[]>([]);
  const [pressed, setPressed] = useState<string[]>([]);
  const [axes, setAxes] = useState({ lx: 0, ly: 0, rx: 0, ry: 0 });
  const [padSeen, setPadSeen] = useState(false);
  const stateRef = useRef<LivePadState>({ buttons: new Set(), ls: null, rs: null });
  const downAtRef = useRef<Map<string, number>>(new Map());
  const startRef = useRef(performance.now());
  const pausedAtRef = useRef<number | null>(null);
  const lastNativeAtRef = useRef(0);
  const idRef = useRef(0);
  const runningRef = useRef(running);
  runningRef.current = running;

  const isVader = controller === "vader";
  const controllerName = isVader ? "Flydigi Vader 5 Pro" : "EasySMX X20 Pro";
  const artSource = isVader ? VADER_ART : CONTROLLER_ART[finish][side];
  const artAlt = `${controllerName} ${isVader ? "front" : `${finish} `}view`;
  const waitingText = "No live input yet — connect a controller as an Android gamepad and press any button";
  const pairHint = "Works with the EasySMX X20 Pro, Flydigi Vader 5 Pro, or any controller Android exposes as a gamepad. Pair it in Android Bluetooth settings (or plug in a USB / 2.4 GHz receiver), turn it on, and press any button.";

  function applyState(next: LivePadState) {
    if (!runningRef.current) return;
    const now = performance.now();
    const at = Math.round(now - startRef.current);
    const prevLabels = liveLabels(stateRef.current, true);
    const nextLabels = liveLabels(next, true);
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
        if (runningRef.current) setAxes({ lx: d.lx ?? 0, ly: d.ly ?? 0, rx: d.rx ?? 0, ry: d.ry ?? 0 });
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
      if (performance.now() - lastNativeAtRef.current < 1500) return;
      try {
        const pads = navigator.getGamepads ? navigator.getGamepads() : [];
        const connected = Array.from(pads).filter((p): p is Gamepad => !!p && p.connected);
        if (connected.length === 0) return;
        // Prefer a pad that is actively sending input when several are connected.
        const pad = connected.find((p) => p.buttons.some((b) => b.pressed) || p.axes.some((a) => Math.abs(a) > 0.18)) ?? connected[0];
        setPadSeen(true);
        const buttons = new Set<string>();
        pad.buttons.forEach((b, i) => { if (b.pressed) buttons.add(GAMEPAD_BUTTON_LABELS[i] ?? `Button ${i + 1}`); });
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
    downAtRef.current.clear();
    stateRef.current = { buttons: new Set(), ls: null, rs: null };
    setPressed([]);
    setAxes({ lx: 0, ly: 0, rx: 0, ry: 0 });
    startRef.current = performance.now();
    pausedAtRef.current = running ? null : performance.now();
  }

  return (
    <div className="page-stack">
      <div className="live-controls card">
        <button className="button primary" onClick={toggleRunning}>{running ? <><PauseIcon size={15} /> Pause</> : <><PlayIcon size={15} /> Resume</>}</button>
        <button className="button quiet" onClick={clearLog}>Clear log</button>
        <label className="live-ms-toggle"><input type="checkbox" checked={showMs} onChange={(e) => setShowMs(e.currentTarget.checked)} /> Show ms</label>
      </div>

      <div className="card live-preview-card">
        <button type="button" className="preview-toggle" aria-expanded={showArt} onClick={() => setShowArt((s) => !s)}>
          <img className="preview-thumb" src={artSource} alt="" draggable={false} />
          <span>{padSeen ? "Live input arriving — gamepad detected" : waitingText}</span>
          <span className="preview-toggle-label">{showArt ? "Hide" : "Show"}</span>
        </button>
        {showArt && (
          <div className="live-hero">
            <img className="live-hero-img" src={artSource} alt={artAlt} draggable={false} />
            <p>{padSeen ? `${controllerName} or any connected gamepad is sending input — every press and release is logged below.` : pairHint}</p>
          </div>
        )}
        <details className="disclosure"><summary>How this works</summary><div className="disclosure-body"><p>This page only listens: it reads the live gamepad buttons and sticks your controller sends to Android and logs each press and release. It works with any controller Android exposes as a gamepad, including both controllers in this app. Nothing is written to the controller. With “Show ms” on, every entry shows when it happened and how long the button was held. Pause freezes the log; Clear empties it and restarts the timing.</p></div></details>
      </div>

      <div className="radar-grid">
        <Radar label="Left stick" x={axes.lx} y={axes.ly} />
        <Radar label="Right stick" x={axes.rx} y={axes.ry} />
      </div>

      <div className="live-now card">
        <span className="telemetry-label">HELD NOW</span>
        <div className="live-held">
          {pressed.length > 0 ? pressed.map((label) => <span key={label} className="live-chip"><Keycap label={label} held /></span>) : <small>Nothing held — press any button on the controller.</small>}
        </div>
        <div className="stat-pills">
          <span className={`stat-pill ${padSeen ? "ok" : ""}`}>{padSeen ? "Pad detected" : "Waiting for pad"}</span>
          <span className="stat-pill numeric">{entries.length} events</span>
        </div>
      </div>

      <div className="card live-log" role="log" aria-live="polite" aria-label="Button press log">
        <div className="live-log-head">
          <span className="telemetry-label">PRESS LOG</span>
          <span className="live-log-count numeric">{entries.length} {entries.length === 1 ? "event" : "events"}</span>
        </div>
        <div className="live-log-list">
          {entries.length === 0 ? (
            <div className="live-empty">No presses logged yet{running ? "" : " (paused)"}. Press a button on the controller.</div>
          ) : entries.map((entry) => (
            <div key={entry.id} className={`live-entry ${entry.down ? "down" : "up"}`}>
              <span className="live-entry-icon" aria-hidden="true"><EntryArrow down={entry.down} /></span>
              <span className="live-entry-keycap"><Keycap label={entry.label} /></span>
              <span className="live-entry-state">{entry.down ? "pressed" : "released"}</span>
              {showMs && <span className="live-ms numeric">@{entry.atMs} ms{entry.heldMs != null ? ` · held ${entry.heldMs} ms` : ""}</span>}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
