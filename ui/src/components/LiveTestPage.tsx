import { useEffect, useRef, useState } from "react";
import { CONTROLLER_ART, GAMEPAD_BUTTON_LABELS, liveLabels, stickDirection } from "../types";
import type { ControllerFinish, ControllerSide, LiveInputDetail, LivePadState } from "../types";
import { PauseIcon, PlayIcon } from "./Icons";

type LiveTestEntry = { id: number; label: string; down: boolean; atMs: number; heldMs?: number };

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

export default function LiveTestPage({ finish, side }: { finish: ControllerFinish; side: ControllerSide }) {
  const [running, setRunning] = useState(true);
  const [showMs, setShowMs] = useState(true);
  const [showArt, setShowArt] = useState(false);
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
    setAxes({ lx: 0, ly: 0, rx: 0, ry: 0 });
    startRef.current = performance.now();
    pausedAtRef.current = running ? null : performance.now();
    setElapsed(0);
  }

  return (
    <div className="page-stack">
      <div className="live-controls card">
        <button className="button primary" onClick={toggleRunning}>{running ? <><PauseIcon size={15} /> Pause</> : <><PlayIcon size={15} /> Resume</>}</button>
        <button className="button quiet" onClick={clearLog}>Clear log</button>
        <label className="live-ms-toggle"><input type="checkbox" checked={showMs} onChange={(e) => setShowMs(e.currentTarget.checked)} /> Show ms</label>
        <span className="live-clock numeric" aria-label="Elapsed test time">{showMs ? `${elapsed} ms` : `${(elapsed / 1000).toFixed(1)} s`}</span>
      </div>

      <div className="card live-preview-card">
        <button type="button" className="preview-toggle" aria-expanded={showArt} onClick={() => setShowArt((s) => !s)}>
          <img className="preview-thumb" src={CONTROLLER_ART[finish][side]} alt="" draggable={false} />
          <span>{padSeen ? "Live input arriving" : "No live input yet — pair the X20 Pro as a Bluetooth gamepad"}</span>
          <span className="preview-toggle-label">{showArt ? "Hide" : "Show"}</span>
        </button>
        {showArt && (
          <div className="live-hero">
            <img className="live-hero-img" src={CONTROLLER_ART[finish][side]} alt={`EasySMX X20 Pro ${finish} ${side} view`} draggable={false} />
            <p>{padSeen ? "Live input is arriving — every press and release is logged below." : "Pair the X20 Pro to this phone in Android Bluetooth settings as a Bluetooth gamepad (separate from EasyFK’s Connect button), turn it on, and press any button."}</p>
          </div>
        )}
        <details className="disclosure"><summary>How this works</summary><div className="disclosure-body"><p>This page only listens: it reads the live gamepad buttons and sticks your controller sends to Android and logs each press and release. Nothing is written to the controller. With “Show ms” on, every entry shows when it happened and how long the button was held. Pause freezes the clock and the log; Clear empties it and restarts the clock at 0.</p></div></details>
      </div>

      <div className="radar-grid">
        <Radar label="Left stick" x={axes.lx} y={axes.ly} />
        <Radar label="Right stick" x={axes.rx} y={axes.ry} />
      </div>

      <div className="live-now card">
        <span className="telemetry-label">HELD NOW</span>
        <div className="live-held">
          {pressed.length > 0 ? pressed.map((label) => <span key={label} className="live-chip">{label}</span>) : <small>Nothing held — press any button on the controller.</small>}
        </div>
        <div className="stat-pills">
          <span className="stat-pill numeric">{pressCount} presses</span>
          <span className="stat-pill numeric">{entries.length} events</span>
          <span className={`stat-pill ${padSeen ? "ok" : ""}`}>{padSeen ? "Pad detected" : "Waiting for pad"}</span>
        </div>
      </div>

      <div className="live-log" role="log" aria-live="polite" aria-label="Button press log">
        {entries.length === 0 ? (
          <div className="live-empty">No presses logged yet{running ? "" : " (paused)"}. Press a button on the controller.</div>
        ) : entries.map((entry) => (
          <div key={entry.id} className={`live-entry ${entry.down ? "down" : "up"}`}>
            <span className="live-entry-icon" aria-hidden="true">{entry.down ? "↓" : "↑"}</span>
            <strong>{entry.label}</strong>
            <span>{entry.down ? "pressed" : "released"}</span>
            {showMs && <span className="live-ms numeric">@{entry.atMs} ms{entry.heldMs != null ? ` · held ${entry.heldMs} ms` : ""}</span>}
          </div>
        ))}
      </div>
    </div>
  );
}
