import { useEffect, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  CURVE_PRESETS, GAMEPAD_BUTTON_LABELS, MAX_RECORDED_STEPS, REMAP_BUTTONS, TURBO_BUTTONS,
  defaultStudioConfig, liveLabels, snap5, stickDirection, turboHzFromMs, turboMsFromHz,
} from "../types";
import type {
  ApplyReport, ControllerConfig, CurveConfig, LiveInputDetail, LivePadState, MacroSlotConfig, MacroStepConfig, StudioConfig,
} from "../types";
import { Disclosure, ErrorPanel, ModalSheet, RangeSlider, ToggleSwitch } from "./ui";
import { RecordIcon, TrashIcon } from "./Icons";

type StudioTab = "buttons" | "curves" | "rumble" | "macros" | "profiles";
type CurveKey = "leftStick" | "rightStick" | "leftTrigger" | "rightTrigger";
const CURVES: Array<{ key: CurveKey; label: string; full: string }> = [
  { key: "leftStick", label: "Left Stick", full: "Left stick" },
  { key: "rightStick", label: "Right Stick", full: "Right stick" },
  { key: "leftTrigger", label: "Left Trigger", full: "Left trigger" },
  { key: "rightTrigger", label: "Right Trigger", full: "Right trigger" },
];
const BUTTON_FILTERS: Record<string, string[]> = {
  Face: ["A", "B", "X", "Y"],
  Shoulders: ["LB", "RB", "LT", "RT", "L3", "R3"],
  "D-pad": ["D-pad Down", "D-pad Up", "D-pad Right", "D-pad Left"],
  System: ["View", "Menu"],
};
const RGB_MODES = ["Off", "Rainbow", "Solid", "Breathe", "Cycle"];
const RGB_SWATCHES = ["#3D8BFF", "#B8F14C", "#FF5C5C", "#FFB020", "#B47CFF", "#2EE6A8", "#FFFFFF", "#15181D"];
const PROFILE_KEY = "easyfk.profiles.v1";

function VibRow({ label, value, disabled, onChange, onToggle }: { label: string; value: number; disabled?: boolean; onChange: (v: number) => void; onToggle: (on: boolean) => void }) {
  const isOn = value > 0;
  return (
    <div className="vib-row">
      <div className="vib-row-top"><span>{label}</span><ToggleSwitch label={`${label} on/off`} checked={isOn} disabled={disabled} onChange={onToggle} /></div>
      <RangeSlider label={label} value={value} disabled={disabled || !isOn} onChange={onChange} ariaLabel={`${label} level`} />
    </div>
  );
}

export default function StudioPage({
  connected, config, setConfig, loaded, setLoaded, readErrors, setReadErrors, dirty, onBaseline,
}: {
  connected: boolean;
  config: StudioConfig;
  setConfig: Dispatch<SetStateAction<StudioConfig>>;
  loaded: boolean;
  setLoaded: (v: boolean) => void;
  readErrors: string[];
  setReadErrors: (v: string[]) => void;
  dirty: boolean;
  onBaseline: (cfg: StudioConfig) => void;
}) {
  const [tab, setTab] = useState<StudioTab>("buttons");
  const [busyAction, setBusyAction] = useState<"read" | "apply" | "">("");
  const [error, setError] = useState("");
  const [report, setReport] = useState<ApplyReport | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [macroSlot, setMacroSlot] = useState(0);
  const [buttonFilter, setButtonFilter] = useState<string>("All");
  const [curveKey, setCurveKey] = useState<CurveKey>("leftStick");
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

  function adoptRead(result: ControllerConfig) {
    const { errors, ...rest } = result;
    const base = defaultStudioConfig();
    const next: StudioConfig = { ...base, ...rest, macros: base.macros.map((slot, i) => rest.macros?.[i] ?? slot) };
    setConfig(next);
    setReadErrors(errors ?? []);
    setLoaded(true);
    onBaseline(next);
  }

  async function readFromController() {
    setBusyAction("read"); setError(""); setReport(null);
    try {
      const result = await invoke<ControllerConfig>("read_controller_config");
      adoptRead(result);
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
        adoptRead(fresh);
      } catch { onBaseline(config); /* keep the applied values visible if the refresh read fails */ }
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
    const rec = recRef.current;
    if (!rec) return;
    window.clearInterval(rec.timer);
    // Finalize like stopRecording: commit base + recorded steps (incl. any held
    // keys as a final step) into the App-owned draft instead of leaving the
    // half-baked pending preview step behind.
    if (rec.labels.length > 0 && rec.steps.length < MAX_RECORDED_STEPS) {
      rec.steps.push({ keys: rec.labels, durationMs: snap5(performance.now() - rec.stepStart), isPause: false });
    }
    setSlotSteps(rec.slotIndex, [...rec.baseSteps, ...rec.steps]);
    recRef.current = null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const visibleButtons = buttonFilter === "All" ? REMAP_BUTTONS : REMAP_BUTTONS.filter((b) => (BUTTON_FILTERS[buttonFilter] ?? []).includes(b));
  const curve = config[curveKey];
  // Input-progress endpoints (see config.rs to_ui_percents); ordered so a
  // deadzone >= outer-full never draws a reversed segment.
  const curveLo = Math.min(curve.innerDeadzone, curve.outerFull);
  const curveHi = Math.max(curve.innerDeadzone, curve.outerFull);
  const setCurve = (c: CurveConfig) => patch({ [curveKey]: c } as Partial<StudioConfig>);
  const masterOff = config.masterIntensityPct === 0;
  const validRgbHex = /^#[0-9a-fA-F]{6}$/.test(config.rgbColorHex);
  const rgbPreview = config.rgbMode === "Off" ? "#22282f" : validRgbHex ? config.rgbColorHex : "#3D8BFF";

  const tabs: Array<{ id: StudioTab; label: string }> = [
    { id: "buttons", label: "Buttons" },
    { id: "curves", label: "Curves" },
    { id: "rumble", label: "Rumble & RGB" },
    { id: "macros", label: "Macros" },
    { id: "profiles", label: "Profiles" },
  ];

  return (
    <div className="page-stack">
      {!connected && <div className="inline-callout">Connect and verify your X20 Pro on the Home tab before reading or writing Studio settings.</div>}

      <div className="studio-actionbar">
        <button className="button quiet grow" onClick={readFromController} disabled={disabled}>{busyAction === "read" ? "Reading…" : loaded ? "Re-read" : "Read"}</button>
        <button className="button primary grow" onClick={() => { setConfirmed(false); setConfirm(true); }} disabled={disabled}>
          Apply{dirty && <span className="dirty-dot" aria-label="Unsaved changes" />}
        </button>
      </div>
      {dirty && <p className="dirty-note">Unsaved changes — tap Apply to write them to the controller.</p>}
      <Disclosure title="What Read and Apply do"><p>Read loads the X20 Pro’s current button assignments, curves, vibration, RGB, and M1–M6 macros over Bluetooth. Apply re-reads each record, writes only changed sections, then reads them back and compares — success is reported only when every written section matches. Nothing is written until you confirm. Your draft is kept when you switch tabs.</p></Disclosure>

      {busy && <div className="busy-line"><span className="spinner" />{busyAction === "read" ? "Reading configuration records from the controller…" : "Writing changed sections and verifying read-back. Keep the controller nearby and awake."}</div>}
      {error && <ErrorPanel message={error} />}
      {readErrors.length > 0 && <div className="error-panel" role="alert"><strong>Some records couldn’t be read — showing defaults for those</strong><ul className="error-fixes">{readErrors.map((item) => <li key={item}>{item}</li>)}</ul><p>How to fix: keep the controller awake and near the phone, then tap “Re-read”. Sections listed here were not loaded from the pad, so applying without re-reading may overwrite them with the defaults shown. If one section keeps failing to read, note its name above when reporting the problem.</p></div>}
      {report && <div className="success-panel"><strong>{report.verifiedReadback ? "Applied and verified" : "Apply finished"}</strong><p>{report.summary}</p>{report.sectionsSkipped.length > 0 && <small>Skipped: {report.sectionsSkipped.join(", ")}</small>}</div>}

      <div className="subtab-row" role="tablist" aria-label="Studio sections">
        {tabs.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={`subtab ${tab === t.id ? "active" : ""}`} onClick={() => setTab(t.id)}>{t.label}{t.id === "macros" && recording && <span className="rec-tab-dot" aria-label="Recording in progress" />}</button>
        ))}
      </div>

      {tab === "buttons" && (
        <div className="page-stack tight">
          <section className="card">
            <div className="eyebrow">TURBO SPEED</div>
            <h2 className="card-title">Shared turbo rate</h2>
            <RangeSlider label="Turbo speed" min={33} max={1000} value={turboMsFromHz(config.turboSpeedHz)} disabled={disabled} onChange={(v) => patch({ turboSpeedHz: turboHzFromMs(v) })} format={(v) => `${v} ms · ${Math.min(30, Math.max(1, config.turboSpeedHz || 10))} Hz`} ariaLabel="Turbo speed in milliseconds between firings" />
            <p className="muted small">The pad stores one shared turbo rate (1–30 Hz); the per-button ms fields set that same shared rate. Manual rapid-fires while held, Auto keeps firing after one press, Off is normal.</p>
          </section>

          <div className="chip-row" role="group" aria-label="Filter buttons">
            {["All", ...Object.keys(BUTTON_FILTERS)].map((f) => (
              <button key={f} type="button" className={`chip ${buttonFilter === f ? "active" : ""}`} aria-pressed={buttonFilter === f} onClick={() => setButtonFilter(f)}>{f}</button>
            ))}
          </div>

          <div className="button-list">
            {visibleButtons.map((source) => {
              const turboMode = config.turbo?.[source] ?? "off";
              const isTurboButton = TURBO_BUTTONS.includes(source);
              return (
                <article className="card button-card" key={source}>
                  <div className="button-card-head"><strong>{source}</strong><span aria-hidden="true" className="remap-arrow">→</span></div>
                  <label className="field-label">Sends
                    <select className="select" value={config.remaps[source] ?? source} disabled={disabled} onChange={(e) => patch({ remaps: { ...config.remaps, [source]: e.currentTarget.value } })} aria-label={`${source} sends`}>
                      {REMAP_BUTTONS.map((target) => <option key={target} value={target}>{target}</option>)}
                    </select>
                  </label>
                  {isTurboButton && (
                    <div className="turbo-row">
                      <div className="turbo-pills" role="group" aria-label={`${source} turbo mode`}>
                        {[["off", "Off"], ["manual", "Manual"], ["auto", "Auto"]].map(([v, l]) => (
                          <button key={v} type="button" disabled={disabled} aria-pressed={turboMode === v} className={`turbo-pill ${turboMode === v ? "active" : ""}`} onClick={() => patch({ turbo: { ...config.turbo, [source]: v } })}>{l}</button>
                        ))}
                      </div>
                      {turboMode !== "off" && (
                        <label className="turbo-ms">Shared rate (ms)
                          <input type="number" min={33} max={1000} step={1} value={turboMsFromHz(config.turboSpeedHz)} disabled={disabled} onChange={(e) => patch({ turboSpeedHz: turboHzFromMs(Number(e.currentTarget.value)) })} aria-label={`${source} turbo interval in milliseconds (shared rate)`} />
                        </label>
                      )}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
          <button className="button quiet full" disabled={disabled} onClick={() => { const r: Record<string, string> = {}; for (const b of REMAP_BUTTONS) r[b] = b; patch({ remaps: r }); }}>Reset buttons to defaults</button>
          <p className="muted small">M1–M6 paddles are programmed in the Macros tab, not here.</p>
        </div>
      )}

      {tab === "curves" && (
        <div className="page-stack tight">
          <div className="subtab-row wrap" role="group" aria-label="Curve channel">
            {CURVES.map((c) => (
              <button key={c.key} type="button" className={`subtab ${curveKey === c.key ? "active" : ""}`} aria-pressed={curveKey === c.key} onClick={() => setCurveKey(c.key)}>{c.label}</button>
            ))}
          </div>
          <section className="card">
            <div className="card-head-row"><h2 className="card-title">{CURVES.find((c) => c.key === curveKey)?.full}</h2></div>
            <svg className="curve-graph" viewBox="-6 -6 112 112" aria-hidden="true">
              {[20, 40, 60, 80].map((g) => <g key={g}><line x1={g} y1={0} x2={g} y2={100} className="curve-grid" /><line x1={0} y1={g} x2={100} y2={g} className="curve-grid" /></g>)}
              <path d="M0 100 L100 0" className="curve-diagonal" />
              <line x1={0} y1={100} x2={curveLo} y2={100} className="curve-dead" />
              <path d={`M${curveLo} 100 C ${curve.p1x} ${100 - curve.p1y}, ${curve.p2x} ${100 - curve.p2y}, ${curveHi} 0`} className="curve-line" />
              <line x1={curveHi} y1={0} x2={100} y2={0} className="curve-sat" />
              <circle cx={curveLo} cy={100} r={2.4} className="curve-point" />
              <circle cx={curve.p1x} cy={100 - curve.p1y} r={2.6} className="curve-point" />
              <circle cx={curve.p2x} cy={100 - curve.p2y} r={2.6} className="curve-point" />
              <circle cx={curveHi} cy={0} r={2.6} className="curve-point end" />
            </svg>
            <div className="curve-legend numeric"><span>Inner {curve.innerDeadzone}%</span><span>Outer {curve.outerFull}%</span><span>P1 ({curve.p1x}, {curve.p1y})</span><span>P2 ({curve.p2x}, {curve.p2y})</span></div>
            <div className="chip-row" aria-label="Curve presets">
              {Object.entries(CURVE_PRESETS).map(([id, p]) => (
                <button key={id} type="button" className="chip" disabled={disabled} onClick={() => setCurve({ ...curve, p1x: p.p1x, p1y: p.p1y, p2x: p.p2x, p2y: p.p2y })}>{p.label}</button>
              ))}
            </div>
            <RangeSlider label="Inner deadzone" value={curve.innerDeadzone} disabled={disabled} onChange={(v) => setCurve({ ...curve, innerDeadzone: v })} />
            <RangeSlider label="Outer full" value={curve.outerFull} disabled={disabled} onChange={(v) => setCurve({ ...curve, outerFull: v })} />
            <RangeSlider label="Point 1 X" value={curve.p1x} disabled={disabled} onChange={(v) => setCurve({ ...curve, p1x: v })} />
            <RangeSlider label="Point 1 Y" value={curve.p1y} disabled={disabled} onChange={(v) => setCurve({ ...curve, p1y: v })} />
            <RangeSlider label="Point 2 X" value={curve.p2x} disabled={disabled} onChange={(v) => setCurve({ ...curve, p2x: v })} />
            <RangeSlider label="Point 2 Y" value={curve.p2y} disabled={disabled} onChange={(v) => setCurve({ ...curve, p2y: v })} />
          </section>
          <section className="card switch-card">
            <div className="switch-row"><div><strong>Invert Y</strong><small>Both sticks</small></div><ToggleSwitch label="Invert Y" checked={config.invertY} disabled={disabled} onChange={(on) => patch({ invertY: on })} /></div>
            <div className="switch-row"><div><strong>Swap sticks</strong><small>Left / right</small></div><ToggleSwitch label="Swap sticks" checked={config.swapSticks} disabled={disabled} onChange={(on) => patch({ swapSticks: on })} /></div>
          </section>
        </div>
      )}

      {tab === "rumble" && (
        <div className="page-stack tight">
          <section className="card">
            <div className="eyebrow">VIBRATION</div>
            <h2 className="card-title">Rumble motors</h2>
            <VibRow label="Master intensity" value={config.masterIntensityPct} disabled={disabled} onChange={(v) => patch({ masterIntensityPct: v })} onToggle={(on) => toggleVibration("master", config.masterIntensityPct, on)} />
            <VibRow label="Left grip motor" value={config.leftGripPct} disabled={disabled} onChange={(v) => patch({ leftGripPct: v })} onToggle={(on) => toggleVibration("leftGrip", config.leftGripPct, on)} />
            <VibRow label="Right grip motor" value={config.rightGripPct} disabled={disabled} onChange={(v) => patch({ rightGripPct: v })} onToggle={(on) => toggleVibration("rightGrip", config.rightGripPct, on)} />
            <VibRow label="Left trigger motor" value={config.leftTriggerPct} disabled={disabled} onChange={(v) => patch({ leftTriggerPct: v })} onToggle={(on) => toggleVibration("leftTrigger", config.leftTriggerPct, on)} />
            <VibRow label="Right trigger motor" value={config.rightTriggerPct} disabled={disabled} onChange={(v) => patch({ rightTriggerPct: v })} onToggle={(on) => toggleVibration("rightTrigger", config.rightTriggerPct, on)} />
            {masterOff && <p className="warning-note" role="status">Master is off — every motor is effectively 0%. Turn Master back on to restore levels.</p>}
            <p className="muted small">Percentages set each channel’s rumble ceiling. Off sets a motor to 0%; switching back on restores its previous level. Master off zeroes every motor.</p>
          </section>

          <section className="card">
            <div className="eyebrow">SLEEP TIMER</div>
            <h2 className="card-title">Idle auto-shutdown</h2>
            <div className="chip-row" role="group" aria-label="Sleep timer presets">
              {[["never", "Never"], ["5", "5m"], ["10", "10m"], ["15", "15m"], ["30", "30m"]].map(([v, l]) => {
                const active = (v === "never" && config.idleShutdownMinutes == null) || String(config.idleShutdownMinutes) === v;
                return <button key={v} type="button" className={`chip ${active ? "active" : ""}`} aria-pressed={active} disabled={disabled} onClick={() => patch({ idleShutdownMinutes: v === "never" ? null : Number(v) })}>{l}</button>;
              })}
            </div>
            <label className="field-label">Exact minutes (1–30)
              <select className="select" value={config.idleShutdownMinutes == null ? "never" : String(config.idleShutdownMinutes)} disabled={disabled} onChange={(e) => patch({ idleShutdownMinutes: e.currentTarget.value === "never" ? null : Number(e.currentTarget.value) })}>
                <option value="never">Never</option>
                {Array.from({ length: 30 }, (_, i) => i + 1).map((m) => <option key={m} value={m}>{m} min</option>)}
              </select>
            </label>
            <p className="muted small">The pad powers itself off after this many idle minutes (“Never” disables auto-shutdown). It lives in the same motor record as Vibration, so Apply writes both in one verified pass.</p>
          </section>

          <section className="card">
            <div className="eyebrow">RGB LIGHTING</div>
            <h2 className="card-title">LED colour</h2>
            <div className="rgb-glow" style={{ background: rgbPreview, boxShadow: config.rgbMode === "Off" ? "none" : `0 0 22px ${rgbPreview}` }} aria-hidden="true" />
            <div className="chip-row" role="group" aria-label="RGB mode">
              {RGB_MODES.map((m) => (
                <button key={m} type="button" className={`chip ${config.rgbMode === m ? "active" : ""}`} aria-pressed={config.rgbMode === m} disabled={disabled} onClick={() => patch({ rgbMode: m })}>{m}</button>
              ))}
            </div>
            <div className="color-row">
              <input type="color" value={validRgbHex ? config.rgbColorHex : "#3D8BFF"} disabled={disabled} onChange={(e) => patch({ rgbColorHex: e.currentTarget.value.toUpperCase() })} aria-label="RGB colour picker" />
              <input type="text" className="text-input grow" value={config.rgbColorHex} disabled={disabled} onChange={(e) => patch({ rgbColorHex: e.currentTarget.value })} placeholder="#3D8BFF" aria-label="RGB colour hex" />
            </div>
            <div className="swatch-row" aria-label="Quick colours">
              {RGB_SWATCHES.map((c) => (
                <button key={c} type="button" className={`swatch ${config.rgbColorHex.toUpperCase() === c ? "active" : ""}`} style={{ background: c }} aria-label={`Use colour ${c}`} disabled={disabled} onClick={() => patch({ rgbColorHex: c })} />
              ))}
            </div>
            <RangeSlider label="Brightness" value={config.rgbBrightness} disabled={disabled} onChange={(v) => patch({ rgbBrightness: v })} />
          </section>
        </div>
      )}

      {tab === "macros" && (
        <div className="page-stack tight">
          <div className="subtab-row wrap" role="tablist" aria-label="Macro slot">
            {config.macros.map((s, i) => (
              <button key={s.slotName} type="button" role="tab" aria-selected={macroSlot === i} className={`subtab slot-pill ${macroSlot === i ? "active" : ""}`} disabled={disabled || recording} onClick={() => setMacroSlot(i)}>
                {s.slotName}{s.steps.length > 0 && <span className="slot-badge numeric">{s.steps.length}</span>}
              </button>
            ))}
          </div>

          <section className="card recorder-card">
            <div className="recorder-head"><span className={`rec-dot ${recording ? "on" : ""}`} aria-hidden="true" /><strong>{recording ? `Recording ${slot?.slotName ?? ""}… ${recSeconds}s · ${recStepCount} steps` : `Live recorder · ${slot?.slotName ?? ""}`}</strong></div>
            <p className="muted small">{padStatus || "No live gamepad input detected yet. Pair the X20 Pro to this phone in Android Bluetooth settings as a gamepad (separate from EasyFK’s Connect), switch it on, and press any button."}</p>
            {recording && <p className="rec-now" role="status">Now pressing: {liveNow.length > 0 ? liveNow.join(" + ") : "— (pause — let go of everything to add a pause)"}</p>}
            {!recording ? (
              <button className="button primary full" disabled={busy} onClick={startRecording}><RecordIcon size={14} /> Record my presses</button>
            ) : (
              <button className="button danger full" disabled={busy} onClick={stopRecording}>■ Stop recording</button>
            )}
            <div className="switch-row"><div><strong>Append</strong><small>Keep existing steps</small></div><ToggleSwitch label="Append to existing steps" checked={recordAppend} disabled={recording || busy} onChange={setRecordAppend} /></div>
            <Disclosure title="How live recording works"><p>EasyFK listens to the Android gamepad input stream from your paired controller. While recording, every change in what you hold becomes a step: held buttons and stick directions become the keys, and how long you held that combination becomes its duration. Letting go records a pause. Recording only changes the draft — use Apply (with its read-back check) to write it. Up to 42 steps.</p></Disclosure>
          </section>

          {slot && (
            <section className="card">
              <div className="field-label">Trigger mode</div>
              <div className="segmented-row" role="group" aria-label="Trigger mode">
                {[{ v: 0, l: "Once" }, { v: 1, l: "Hold to loop" }].map((o) => (
                  <button
                    key={o.v}
                    type="button"
                    className={`chip grow-chip ${slot.triggerMode === o.v ? "active" : ""}`}
                    aria-pressed={slot.triggerMode === o.v}
                    disabled={disabled || recording}
                    onClick={() => patchSlot(o.v === 0
                      ? { triggerMode: 0, loopIntervalMs: 0 }
                      : { triggerMode: 1, loopIntervalMs: slot.loopIntervalMs >= 5 ? slot.loopIntervalMs : 40 })}
                  >{o.l}</button>
                ))}
              </div>
              <label className="field-label">Loop interval (ms)
                <input
                  type="number"
                  min={5}
                  max={20475}
                  step={5}
                  className="text-input"
                  value={slot.triggerMode === 0 ? 0 : slot.loopIntervalMs}
                  disabled={disabled || recording || slot.triggerMode === 0}
                  onChange={(e) => patchSlot({ loopIntervalMs: Math.min(20475, Math.max(5, Number(e.currentTarget.value) || 40)) })}
                />
              </label>
              <p className="muted small">
                {slot.triggerMode === 0
                  ? "Once plays the steps a single time when the macro is triggered. Its loop interval is fixed at 0 ms."
                  : "Hold to loop repeats the steps every loop interval (minimum 5 ms) for as long as the macro is held. Default 40 ms."}
              </p>
              <div className="step-list">
                {slot.steps.map((step, i) => (
                  <div className="macro-step" key={i}>
                    <span className="step-index numeric">{String(i + 1).padStart(2, "0")}</span>
                    <input type="text" className="text-input" aria-label={`Step ${i + 1} keys`} placeholder="Keys, e.g. A, RT" disabled={disabled || step.isPause || recording} value={step.keys.join(", ")} onChange={(e) => patchStep(i, { keys: e.currentTarget.value.split(",").map((k) => k.trim()).filter(Boolean), isPause: false })} />
                    <label className="step-ms"><input type="number" min={5} step={5} aria-label={`Step ${i + 1} duration ms`} disabled={disabled || recording} value={step.durationMs} onChange={(e) => patchStep(i, { durationMs: Number(e.currentTarget.value) || 5 })} /><span>ms</span></label>
                    <label className="step-pause"><input type="checkbox" checked={step.isPause} disabled={disabled || recording} onChange={(e) => patchStep(i, { isPause: e.currentTarget.checked, keys: e.currentTarget.checked ? [] : step.keys })} /> Pause</label>
                    <button type="button" className="icon-button" aria-label={`Remove step ${i + 1}`} disabled={disabled || recording} onClick={() => patchSlot({ steps: slot.steps.filter((_, j) => j !== i) })}><TrashIcon size={17} /></button>
                  </div>
                ))}
              </div>
              {slot.steps.length === 0 && <p className="muted">This slot is empty on the controller.</p>}
              <div className="action-row-wrap">
                <button className="button quiet grow" disabled={disabled || recording} onClick={() => patchSlot({ steps: [...slot.steps, { keys: ["A"], durationMs: 80, isPause: false }] })}>Add press step</button>
                <button className="button quiet grow" disabled={disabled || recording} onClick={() => patchSlot({ steps: [...slot.steps, { keys: [], durationMs: 50, isPause: true }] })}>Add pause step</button>
              </div>
              <p className="muted small">Empty slots are left as they are on the controller — they are not cleared.</p>
            </section>
          )}
        </div>
      )}

      {tab === "profiles" && (
        <div className="page-stack tight">
          <section className="card">
            <div className="eyebrow">PHONE PROFILES</div>
            <h2 className="card-title">Save draft</h2>
            <p className="muted small">Profiles are copies of the draft saved only on this phone — loading or importing one changes the draft, never the controller, until you tap Apply.</p>
            <div className="inline-form">
              <input className="text-input grow" type="text" value={profileName} onChange={(e) => setProfileName(e.currentTarget.value)} placeholder="Profile name" aria-label="Profile name" />
              <button className="button primary" onClick={saveProfile}>Save profile</button>
            </div>
            {profileNames.length > 0 && (
              <div className="inline-form">
                <select className="select grow" value={effectiveProfile} onChange={(e) => setSelectedProfile(e.currentTarget.value)} aria-label="Saved profile">
                  {profileNames.map((name) => <option key={name} value={name}>{name}</option>)}
                </select>
                <button className="button quiet" onClick={loadProfile}>Load</button>
                <button className="button quiet danger-text" onClick={deleteProfile}>Delete</button>
              </div>
            )}
            {profileMsg && <p className="muted" role="status">{profileMsg}</p>}
          </section>
          <section className="card">
            <div className="eyebrow">PRESETS & JSON</div>
            <h2 className="card-title">Quick drafts</h2>
            <div className="stack-actions">
              <button className="button quiet full left" onClick={ecoDraft}>Eco draft: motors 0 + LEDs off</button>
              <button className="button quiet full left" onClick={defaultsDraft}>Reset draft to defaults</button>
              <button className="button quiet full left" onClick={exportProfile}>Copy config JSON</button>
              <button className="button quiet full left" onClick={() => setShowImport((s) => !s)}>Import JSON…</button>
            </div>
            {showImport && (
              <div className="import-box">
                <textarea className="textarea" value={importText} onChange={(e) => setImportText(e.currentTarget.value)} placeholder="Paste an EasyFK Studio config JSON here…" aria-label="Import config JSON" />
                <button className="button primary full" onClick={importProfile}>Import into draft</button>
              </div>
            )}
          </section>
        </div>
      )}

      <ModalSheet open={confirm} busy={busy} titleId="studio-confirm-title" eyebrow="BEFORE WRITING TO THE CONTROLLER" onClose={() => setConfirm(false)}>
        <h2 id="studio-confirm-title" className="modal-title">Apply Studio settings?</h2>
        <p className="muted">EasyFK will re-read the X20 Pro identity and every configuration record, write only the sections that differ, then read each written section back and compare it. If a read-back does not match, the apply stops and reports the section. Firmware/bootloader commands are never sent.</p>
        <label className="confirm-check"><input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.currentTarget.checked)} /><span>The verified EasySMX X20 Pro is connected over Bluetooth and will stay nearby and awake during the apply.</span></label>
        {error && <ErrorPanel message={error} />}
        <div className="modal-actions">
          <button className="button quiet" onClick={() => setConfirm(false)} disabled={busy}>Cancel</button>
          <button className="button primary" onClick={applyToController} disabled={!confirmed || busy}>{busyAction === "apply" ? "Applying & verifying…" : "Apply verified settings"}</button>
        </div>
      </ModalSheet>
    </div>
  );
}
