import { useState } from "react";
import type { ControllerStatus } from "../types";
import { THEMES, applyTheme, getStoredTheme } from "../theme";
import { ChevronRightIcon } from "./Icons";

const LICENSES = [
  { href: "/licenses/GPL-3.0.txt", label: "GPL-3.0-or-later" },
  { href: "/licenses/THIRD_PARTY.md", label: "Credits & license inventory" },
  { href: "/licenses/NOTICE.txt", label: "Project notice" },
  { href: "/licenses/Apache-2.0.txt", label: "Apache-2.0" },
  { href: "/licenses/MIT.txt", label: "MIT" },
  { href: "/licenses/MPL-2.0.txt", label: "MPL-2.0" },
  { href: "/licenses/NOTICE-android-usb-serial.txt", label: "USB serial notice" },
];

export default function DevicePage({ status, connected }: { status: ControllerStatus; connected: boolean }) {
  const [activeTheme, setActiveTheme] = useState(getStoredTheme);
  const rows: Array<[string, string]> = [
    ["Model", status.model ?? "Not connected"],
    ["Connection", connected ? "Bluetooth Low Energy" : "—"],
    ["Address", status.address ?? "—"],
    ["Firmware", status.firmware ?? "—"],
    ["Battery", status.batteryPercent != null ? `${status.batteryPercent}%${status.charging ? " · Charging" : ""}` : status.batteryLevel == null ? "Not available" : `${status.batteryLevel * 25}% (4-step gauge)${status.charging ? " · Charging" : ""}`],
  ];
  return (
    <div className="page-stack">
      <section className="card">
        <div className="eyebrow">APPEARANCE</div>
        <h2 className="card-title">App theme</h2>
        <p className="muted">Choose how EasyFK looks. Your choice is saved on this phone.</p>
        <div className="theme-grid" role="radiogroup" aria-label="App theme">
          {THEMES.map((theme) => {
            const selected = activeTheme === theme.id;
            return (
              <button
                key={theme.id}
                type="button"
                role="radio"
                aria-checked={selected}
                className={`theme-option ${selected ? "active" : ""}`}
                onClick={() => { applyTheme(theme.id); setActiveTheme(theme.id); }}
              >
                <span className="theme-swatches" aria-hidden="true">
                  {theme.swatches.map((color) => <span key={color} style={{ background: color }} />)}
                </span>
                <span className="theme-copy"><strong>{theme.name}</strong><small>{theme.description}</small></span>
                <span className="theme-check" aria-hidden="true">{selected ? "✓" : ""}</span>
              </button>
            );
          })}
        </div>
      </section>

      <section className="card">
        <div className="eyebrow">CONNECTION</div>
        <h2 className="card-title">Connection details</h2>
        <p className="muted">The app only accepts the X20 Pro identity response. Other KeyLinker devices are rejected.</p>
        <div className="detail-list">
          {rows.map(([label, value]) => (
            <div className="detail-row" key={label}><span>{label}</span><strong>{value}</strong></div>
          ))}
        </div>
      </section>

      <section className="card">
        <div className="eyebrow">SAFETY</div>
        <h2 className="card-title">Safety guardrails</h2>
        <ul className="safety-list">
          <li>Firmware update and bootloader commands are deliberately blocked.</li>
          <li>BLE Studio writes are read-back verified in-app; physical-device behaviour still needs on-device confirmation.</li>
          <li>USB screen transfer remains <strong>EXPERIMENTAL</strong> and hardware-unverified.</li>
          <li>Only a verified EasySMX X20 Pro (VID:PID 1020:2006) is accepted for X20 configuration.</li>
        </ul>
      </section>

      <section className="card">
        <div className="eyebrow">ABOUT & LEGAL</div>
        <h2 className="card-title">EasyFK <span className="title-sub">by NanzLab</span></h2>
        <p className="muted">EasyFK is free software licensed under <strong>GNU GPL version 3 or later</strong>. It is provided without warranty. You may redistribute and modify it under the terms of that license.</p>
        <div className="credit-grid">
          <div><strong>NanzLab</strong><small>EasyFK Android app, X20 Pro integration, and UI.</small></div>
          <div><strong>Amjad AAYD · Voltgeist</strong><small>Upstream KeyLinker and LT165 protocol research, plus the X20 Pro product artwork and wallpaper used in this app; GPL-3.0-or-later.</small></div>
          <div><strong>Mikalai Kaliaha · OpenFlydigi</strong><small>Vader 5 Pro USB-HID identification and firmware field reference; MIT source and CC0 protocol documentation. See bundled OpenFlydigi notice.</small></div>
          <div><strong>Flydigi</strong><small>Vader 5 Pro product image from Flydigi’s official store listing, used for controller identification. Flydigi and Vader are trademarks of their owner.</small></div>
          <div><strong>MnlPhlp</strong><small>tauri-plugin-blec · MIT OR Apache-2.0.</small></div>
          <div><strong>s00d</strong><small>tauri-plugin-serialplugin 4.0.0 · Apache-2.0 OR MIT; android-usb-serial · Apache-2.0 OR MIT.</small></div>
          <div><strong>Tauri, React, Vite, and TypeScript contributors</strong><small>See the bundled third-party notices for component-by-component license details.</small></div>
        </div>
        <div className="license-links">
          {LICENSES.map((item) => (
            <a className="license-pill" href={item.href} key={item.href}>{item.label}<ChevronRightIcon size={14} /></a>
          ))}
        </div>
        <p className="legal-note">EasyFK is an independent, unofficial project—not affiliated with or endorsed by EasySMX or Voltgeist. Product and project names are used only for identification; trademarks belong to their owners.</p>
      </section>
    </div>
  );
}
