import { CONTROLLER_ART } from "../types";
import type { ControllerFinish, ControllerSide, ControllerStatus, View } from "../types";
import { ErrorPanel, SegmentedControl } from "./ui";
import { CheckIcon, DisplayIcon, LiveIcon, RefreshIcon, StudioIcon } from "./Icons";

export default function OverviewPage({
  status, busy, busyLabel, error, finish, side, onFinish, onSide, onConnect, onRefresh, onDisconnect, onNavigate,
}: {
  status: ControllerStatus;
  busy: boolean;
  busyLabel: string;
  error: string;
  finish: ControllerFinish;
  side: ControllerSide;
  onFinish: (f: ControllerFinish) => void;
  onSide: (s: ControllerSide) => void;
  onConnect: () => void;
  onRefresh: () => void;
  onDisconnect: () => void;
  onNavigate: (v: View) => void;
}) {
  const connected = status.connected;
  const batteryPct = status.batteryPercent ?? (status.batteryLevel == null ? null : status.batteryLevel * 25);
  const batteryNote =
    batteryPct == null
      ? "Not exposed over BLE by this pad right now"
      : status.charging
        ? `Charging${status.batteryLevel != null && status.batteryPercent == null ? ` · level ${status.batteryLevel} of 4` : ""}`
        : status.batteryPercent != null
          ? status.batteryLevel != null ? "Pad reports 4 levels · shown as %" : "From BLE battery service"
          : `Level ${status.batteryLevel} of 4 · shown as %`;

  return (
    <div className="page-stack">
      <section className="hero-card">
        <div className="hero-art">
          <img className={`controller-photo ${connected ? "is-connected" : ""}`} src={CONTROLLER_ART[finish][side]} alt={`EasySMX X20 Pro ${finish} finish, ${side} view`} draggable={false} />
          <span className="hero-caption">X20 PRO · {finish.toUpperCase()} · {side.toUpperCase()}</span>
          <span className={`status-pill ${connected ? "online" : "offline"}`}><span className="status-dot" />{connected ? "Online" : "Offline"}</span>
        </div>
        <div className="hero-toggles">
          <SegmentedControl label="Controller side" value={side} onChange={onSide} options={[{ value: "front", label: "Front" }, { value: "rear", label: "Rear" }]} />
          <SegmentedControl label="Controller finish" value={finish} onChange={onFinish} options={[{ value: "black", label: "Black" }, { value: "white", label: "White" }]} />
        </div>
        <div className="hero-summary">
          <span className="summary-check" aria-hidden="true"><CheckIcon size={13} /></span>
          <div>
            <strong>{connected ? "Identity verified — EasySMX X20 Pro" : "Connect your controller"}</strong>
            <p>{status.message}</p>
          </div>
        </div>
        {error && <ErrorPanel message={error} />}
        {busy && <div className="busy-line"><span className="spinner" />{busyLabel}</div>}
        {connected ? (
          <div className="hero-actions">
            <button className="button primary grow" onClick={onRefresh} disabled={busy}><RefreshIcon size={16} /> Refresh status</button>
            <button className="button quiet" onClick={onDisconnect} disabled={busy}>Disconnect</button>
          </div>
        ) : (
          <button className="button primary full" onClick={onConnect} disabled={busy}>{busy ? "Connecting…" : "Connect X20 Pro"}</button>
        )}
        <details className="disclosure"><summary>What this does</summary><div className="disclosure-body"><p>{connected ? "Refresh status re-reads the exact model identity and optional BLE battery level. Disconnect closes the active BLE session; it does not reset or modify controller settings." : "Connect requests Android Nearby Devices permission, scans for KeyLinker BLE devices, and accepts only the X20 Pro identity. It sends a read-only identity query; it does not alter settings."}</p></div></details>
      </section>

      <section className="telemetry-grid" aria-label="Controller status">
        <article className="telemetry-card">
          <span className="telemetry-label">BATTERY</span>
          <strong className="numeric">{batteryPct != null ? `${batteryPct}%` : "—"}</strong>
          <div className="battery-track"><span className="battery-fill" style={{ width: `${batteryPct ?? 0}%` }} /></div>
          <small>{batteryNote}</small>
        </article>
        <article className="telemetry-card">
          <span className="telemetry-label">FIRMWARE</span>
          <strong className="numeric firmware-value">{status.firmware ?? "—"}</strong>
          <small>{status.firmware ? "Reported by controller" : "Read on connect"}</small>
        </article>
      </section>

      <section aria-label="Quick actions">
        <h2 className="section-title">Quick actions</h2>
        <div className="quick-grid">
          <button type="button" className="quick-card" onClick={() => onNavigate("studio")}><StudioIcon size={22} /><span>Studio</span><small>Buttons, curves & macros</small></button>
          <button type="button" className="quick-card" onClick={() => onNavigate("live")}><LiveIcon size={22} /><span>Live test</span><small>Press & stick test</small></button>
          <button type="button" className="quick-card" onClick={() => onNavigate("display")}><DisplayIcon size={22} /><span>Display</span><small>USB-C screen artwork</small></button>
          <button type="button" className="quick-card vader-accent" onClick={() => onNavigate("vader")}><span className="quick-vader-dot" aria-hidden="true" /><span>Vader 5 Pro</span><small>USB configuration</small></button>
        </div>
      </section>

      <section className="info-pill">
        <span className="info-icon" aria-hidden="true">i</span>
        <div><strong>Verified Studio writes</strong><p>Studio reads every configuration record first, writes only changed sections, then reads each back and compares before reporting success. Firmware and bootloader commands stay blocked.</p></div>
      </section>
    </div>
  );
}
