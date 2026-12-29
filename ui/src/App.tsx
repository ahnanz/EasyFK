import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { defaultStudioConfig, initialStatus } from "./types";
import type { ControllerFinish, ControllerSide, ControllerStatus, StudioConfig, View } from "./types";
import OverviewPage from "./components/OverviewPage";
import StudioPage from "./components/StudioPage";
import LiveTestPage from "./components/LiveTestPage";
import ScreenPage from "./components/ScreenPage";
import Vader5Page from "./components/Vader5Page";
import DevicePage from "./components/DevicePage";
import { DeviceIcon, DisplayIcon, HomeIcon, LiveIcon, StudioIcon } from "./components/Icons";

const NAV: Array<{ view: View; label: string; Icon: typeof HomeIcon }> = [
  { view: "overview", label: "Home", Icon: HomeIcon },
  { view: "studio", label: "Studio", Icon: StudioIcon },
  { view: "live", label: "Live", Icon: LiveIcon },
  { view: "display", label: "Display", Icon: DisplayIcon },
  { view: "device", label: "Device", Icon: DeviceIcon },
];

const HEADINGS: Record<View, { eyebrow: string; title: string; sub: string }> = {
  overview: { eyebrow: "EASYSMX · X20 PRO", title: "Your controller", sub: "Everything for your X20 Pro — connect, configure, test, and personalise the screen." },
  studio: { eyebrow: "EASYSMX · X20 PRO", title: "Studio", sub: "Buttons, curves, rumble, RGB and macros. Your draft is kept while you move around." },
  live: { eyebrow: "GAMEPAD · LIVE TEST", title: "Live test", sub: "Press the physical buttons and move the sticks; every press lands here as it happens." },
  display: { eyebrow: "EASYSMX · X20 PRO", title: "Display", sub: "Use USB-C OTG to transfer artwork in the controller’s white-flash screen mode." },
  device: { eyebrow: "EASYSMX · X20 PRO", title: "Device", sub: "Connection details, appearance, safety summary, and about & legal." },
  vader: { eyebrow: "FLYDIGI · VADER 5 PRO", title: "Vader 5 Pro", sub: "Configure the Vader over its USB-C cable or 2.4 GHz receiver via USB OTG. Bluetooth remains gameplay-only." },
};
const VADER_LIVE_HEADING = { eyebrow: "FLYDIGI · VADER 5 PRO", title: "Live test", sub: "Press the physical buttons and move the sticks; every press lands here as it happens." };

export default function App() {
  const [view, setView] = useState<View>("overview");
  const [status, setStatus] = useState<ControllerStatus>(initialStatus);
  const [busy, setBusy] = useState(false);
  const [busyLabel, setBusyLabel] = useState("");
  const [error, setError] = useState("");
  const [finish, setFinish] = useState<ControllerFinish>("black");
  const [side, setSide] = useState<ControllerSide>("front");
  // Which controller the shared pages (heading, Live Test) currently follow.
  const [controller, setController] = useState<"x20" | "vader">("x20");
  // Studio draft lives here so tab switches never wipe unsaved edits.
  const [config, setConfig] = useState<StudioConfig>(defaultStudioConfig);
  const [loaded, setLoaded] = useState(false);
  const [readErrors, setReadErrors] = useState<string[]>([]);
  const [baseline, setBaseline] = useState("");

  const connected = status.connected;
  const isVader = controller === "vader";
  const dirty = loaded && baseline !== "" && JSON.stringify(config) !== baseline;
  const heading = view === "live" && isVader ? VADER_LIVE_HEADING : HEADINGS[view];

  function showX20(nextView: View) {
    setController("x20");
    setView(nextView);
  }

  function showVader() {
    setController("vader");
    setView("vader");
  }

  function navigate(nextView: View) {
    // Home, Studio, Display and Device are X20 Pro pages; Live Test works for
    // whichever controller is selected in the top switch.
    if (nextView !== "live") setController("x20");
    setView(nextView);
  }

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
      setController("x20");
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
      setLoaded(false);
      setBaseline("");
      setReadErrors([]);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="app-shell" data-controller={isVader ? "vader" : "x20"}>
      <header className="topbar">
        <button type="button" className="brand" onClick={() => showX20("overview")} aria-label="EasyFK home">
          <span className="brand-mark"><img src="/brand-icon.png" alt="" draggable={false} /></span>
          <span className="brand-name">EasyFK</span>
        </button>
        <div className="controller-switch" role="group" aria-label="Controller">
          <button type="button" aria-pressed={!isVader} className={!isVader ? "active" : ""} onClick={() => showX20("overview")}>X20 Pro</button>
          <button type="button" aria-pressed={isVader} className={isVader ? "active vader" : ""} onClick={showVader}>Vader 5</button>
        </div>
        <button type="button" className={`status-pill ${connected ? "online" : "offline"}`} onClick={() => showX20("overview")} aria-label={connected ? "X20 Pro online — view status" : "X20 Pro offline — connect"}>
          <span className="status-dot" />{connected ? "Online" : "Offline"}
        </button>
      </header>

      <main className="page-main">
        <div className="page-heading">
          <div className="eyebrow">{heading.eyebrow}</div>
          <h1>{heading.title}</h1>
          <p>{heading.sub}</p>
        </div>

        {view === "overview" && (
          <OverviewPage
            status={status} busy={busy} busyLabel={busyLabel} error={error}
            finish={finish} side={side} onFinish={setFinish} onSide={setSide}
            onConnect={connect} onRefresh={refresh} onDisconnect={disconnect}
          />
        )}
        {view === "vader" && <Vader5Page />}
        {view === "live" && <LiveTestPage controller={controller} finish={finish} side={side} />}
        {view === "studio" && (
          <StudioPage
            connected={connected}
            config={config} setConfig={setConfig}
            loaded={loaded} setLoaded={setLoaded}
            readErrors={readErrors} setReadErrors={setReadErrors}
            dirty={dirty}
            onBaseline={(cfg) => setBaseline(JSON.stringify(cfg))}
          />
        )}
        {view === "display" && <ScreenPage />}
        {view === "device" && <DevicePage status={status} connected={connected} />}

        <footer className="footer"><span>EasyFK · by NanzLab</span><span>Android · API 37 target</span></footer>
      </main>

      <nav className="bottom-dock" aria-label="Main navigation">
        <div className="dock-inner">
          {NAV.map(({ view: v, label, Icon }) => (
            <button key={v} type="button" className={`dock-tab ${view === v ? "active" : ""}`} aria-current={view === v ? "page" : undefined} onClick={() => navigate(v)}>
              <Icon size={22} />
              <span>{label}</span>
              {v === "studio" && dirty && <span className="dock-dirty-dot" aria-label="Unsaved Studio changes" />}
            </button>
          ))}
        </div>
      </nav>
    </div>
  );
}
