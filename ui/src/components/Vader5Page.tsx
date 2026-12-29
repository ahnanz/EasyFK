import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { VADER_ART, hexToBytes } from "../types";
import type { VaderFirmwareUpdateInfo, VaderIdentity, VaderUsbDevice } from "../types";
import { Disclosure, ErrorPanel, SegmentedControl } from "./ui";
import { RefreshIcon } from "./Icons";

export default function Vader5Page() {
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
    <div className="page-stack">
      <section className="hero-card vader-hero-card" aria-label="Flydigi Vader 5 Pro">
        <div className="hero-art vader-hero-art">
          <img className="controller-photo vader-photo" src={VADER_ART} alt="Flydigi Vader 5 Pro controller, front view" draggable={false} />
          <span className="hero-caption">FLYDIGI VADER 5 PRO · FRONT</span>
        </div>
      </section>

      <div className="notice-panel"><span className="notice-symbol">i</span><div><strong>USB configuration only</strong><p>Flydigi’s configuration interface is available over a USB-C data cable or 2.4 GHz receiver, not Bluetooth. Connect only one Flydigi USB device at a time. Initial support identifies hardware and reads firmware; settings remain read-only until the firmware dialect and stored-profile backup are verified.</p></div></div>

      <section className="card">
        <div className="eyebrow vader-eyebrow">FLYDIGI VADER 5 PRO</div>
        <h2 className="card-title">Connect by USB</h2>
        <p className="muted">Plug in the controller by USB-C, or plug its 2.4 GHz receiver into the phone with an OTG adapter. Bluetooth pairing is for gameplay only; it does not expose the configuration interface.</p>
        <div className="field-label">Connection</div>
        <SegmentedControl label="Connection" value={transport} disabled={busy || opened} onChange={setTransport} options={[{ value: "cable", label: "USB-C Cable" }, { value: "receiver", label: "2.4G Receiver" }]} />
        <div className="vader-actions">
          <button className="button quiet grow" disabled={busy || opened} onClick={scan}><RefreshIcon size={16} /> Scan USB</button>
        </div>
        <label className="field-label">Flydigi USB device
          <select className="select" value={selected} disabled={busy || opened || devices.length === 0} onChange={(e) => setSelected(e.currentTarget.value)}>
            {devices.length === 0 ? <option value="">No Flydigi HID devices found</option> : devices.map((d) => <option key={d.deviceName} value={d.deviceName}>{d.product || d.manufacturer || "Flydigi Vader 5 Pro"} · {d.deviceName}{d.permissionGranted ? " · permission granted" : ""}</option>)}
          </select>
        </label>
        {!opened ? (
          <button className="button primary full" disabled={busy || !selected} onClick={connect}>{busy ? "Connecting…" : "Connect & identify"}</button>
        ) : (
          <button className="button quiet full" disabled={busy} onClick={disconnect}>Disconnect USB</button>
        )}
        <Disclosure title="What this does"><p>Scan lists only the Flydigi USB product family (VID:PID 37D7:2401). Connect asks Android for USB permission, opens the HID interface, and sends only the read-only identity request. It does not modify controller settings or firmware.</p></Disclosure>
        {busy && <div className="busy-line"><span className="spinner" />{message || "Working…"}</div>}
        {error && <ErrorPanel message={error} />}
        {!busy && message && <p className="status-message" role="status">{message}</p>}
      </section>

      {identity && (
        <>
          <section className="telemetry-grid" aria-label="Vader controller information">
            <article className="telemetry-card"><span className="telemetry-label">MODEL</span><strong className="telemetry-value">{identity.model}</strong><small>DeviceType {identity.deviceType} · {identity.protocol === "legacy-7.1" ? "Legacy protocol 7.1.x" : "GPA6 protocol 7.2.x"}</small></article>
            <article className="telemetry-card"><span className="telemetry-label">CONNECTION</span><strong className="telemetry-value">{identity.connectType}</strong><small>Android USB host · interface report layout {layout?.descriptorParsed ? "parsed" : "fallback"}</small></article>
            <article className="telemetry-card"><span className="telemetry-label">BATTERY</span><strong className="numeric">{identity.charging ? "Charging" : identity.batteryLevel === 6 ? "Charging" : `${identity.batteryLevel}/5`}</strong><small>Read-only status</small></article>
            {Object.entries(identity.firmware).map(([name, version]) => <article className="telemetry-card" key={name}><span className="telemetry-label">{name.toUpperCase()} FIRMWARE</span><strong className="numeric firmware-value">{version ?? "—"}</strong><small>{version ? "Reported by controller" : "Not present"}</small></article>)}
          </section>
          {error && <ErrorPanel message={error} />}

          <section className="card">
            <div className="eyebrow vader-eyebrow">ON-CONTROLLER PROFILES</div>
            <h2 className="card-title">Legacy 7.1 profile backup</h2>
            <p className="muted">Legacy 7.1.x profile reads temporarily select the profile on the controller. EasyFK records the previously active slot and restores it after reading; if restore cannot be confirmed, verify the active profile before playing. This never writes profile data.</p>
            <div className="chip-row" role="group" aria-label="Profile slot">
              {[0, 1, 2, 3].map((slot) => (
                <button key={slot} type="button" className={`chip ${profileSlot === slot ? "active" : ""}`} disabled={busy || identity.protocol !== "legacy-7.1"} aria-pressed={profileSlot === slot} onClick={() => setProfileSlot(slot)}>P{slot + 1}</button>
              ))}
            </div>
            <div className="vader-actions">
              <button className="button primary grow" disabled={busy || identity.protocol !== "legacy-7.1"} onClick={backupLegacyProfile}>{busy ? "Reading…" : "Read profile backup"}</button>
              {profileBackup && <button className="button quiet" disabled={busy} onClick={downloadProfileBackup}>Download JSON backup</button>}
            </div>
            {profileBackup && <div className="success-panel"><strong>Profile {profileBackup.profileId + 1} backed up</strong><p>{Math.floor(profileBackup.bytesHex.length / 2)} bytes captured at {profileBackup.capturedAt}.</p><small>Raw firmware data is preserved in the JSON file; this first Vader build does not edit or restore it yet.</small></div>}
            {identity.protocol === "gpa6-7.2" && <div className="inline-callout">GPA6 7.2.x identity is verified, but its profile backup/editor is not enabled yet. No read or write commands beyond identity were sent.</div>}
          </section>

          <section className="card">
            <div className="eyebrow vader-eyebrow">FIRMWARE</div>
            <h2 className="card-title">Version check & update</h2>
            <p className="muted">Check Flydigi’s official catalog for the Main-chip firmware. The result is read-only; EasyFK does not yet flash firmware. Vader updates may involve Main, RF, SI, and receiver chips in a required order, so an interrupted or mismatched update can brick the controller. We’ll only enable in-app flashing after its full image validation and recovery path are verified.</p>
            <button className="button primary full" disabled={busy || !identity.firmware.Main} onClick={checkFirmware}>{busy ? "Checking…" : "Check latest firmware"}</button>
            {firmwareInfo && (
              <div className={firmwareInfo.updateAvailable ? "firmware-note" : "success-panel"}>
                <strong>{firmwareInfo.updateAvailable ? `Update available: ${firmwareInfo.latestVersion}` : firmwareInfo.latestVersion ? "Firmware is current" : "No update listed"}</strong>
                <p>{firmwareInfo.message}</p>
                {firmwareInfo.releaseNotes && <small>{firmwareInfo.releaseNotes}</small>}
                {firmwareInfo.downloadUrl && <p><a href={firmwareInfo.downloadUrl} target="_blank" rel="noreferrer">Open official firmware package</a></p>}
                {firmwareInfo.updateAvailable && <small>Do not flash the file manually from this link. Use Flydigi Space Station until EasyFK’s validated in-app update flow is available.</small>}
              </div>
            )}
          </section>
        </>
      )}

      <Disclosure title="Compatibility and current limits"><p>Vader 5 Pro firmware 7.1.x uses the legacy profile protocol; 7.2.2.8 uses a separate GPA6 protocol and mapping format. EasyFK refuses unknown versions and will not write to the pad until its protocol is identified and a byte-exact backup path exists. Firmware flashing is not enabled yet.</p></Disclosure>
    </div>
  );
}
