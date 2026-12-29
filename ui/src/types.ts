export type ControllerStatus = {
  connected: boolean;
  model: string | null;
  address: string | null;
  firmware: string | null;
  batteryPercent: number | null;
  batteryLevel: number | null;
  charging: boolean | null;
  message: string;
};

export type View = "overview" | "live" | "studio" | "display" | "device" | "vader";
export type VaderUsbDevice = { deviceName: string; vendorId: number; productId: number; manufacturer: string; product: string; permissionGranted: boolean; interfaces: Array<{ id: number; class: number; subclass: number; protocol: number; endpoints: Array<{ address: number; direction: "in" | "out"; type: number; maxPacketSize: number }> }> };
export type VaderIdentity = { deviceType: number; model: string; connectType: string; batteryLevel: number; charging: boolean; firmware: Record<string, string | null>; protocol: "legacy-7.1" | "gpa6-7.2"; featuresRaw: number | null };
export type VaderFirmwareUpdateInfo = { currentVersion: string; latestVersion: string | null; updateAvailable: boolean; downloadUrl: string | null; releaseNotes: string | null; message: string };
export type VaderUsbBridgeApi = {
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
export type ControllerFinish = "black" | "white";
export type ControllerSide = "front" | "rear";

// Flydigi Vader 5 Pro product image from Flydigi's official store listing —
// used for controller identification; see THIRD_PARTY.md.
export const VADER_ART = "/controllers/vader5_pro/front.webp";

// X20 Pro product artwork from Voltgeist (Amjad AAYD), GPL-3.0-or-later — see THIRD_PARTY.md.
export const CONTROLLER_ART: Record<ControllerFinish, Record<ControllerSide, string>> = {
  black: {
    front: "/controllers/x20_pro/front-full.webp",
    rear: "/controllers/x20_pro/rear-full.webp",
  },
  white: {
    front: "/controllers/x20_pro/finishes/white/front-full.webp",
    rear: "/controllers/x20_pro/finishes/white/rear-full.webp",
  },
};

export type CurveConfig = { innerDeadzone: number; outerFull: number; p1x: number; p1y: number; p2x: number; p2y: number };
export type MacroStepConfig = { keys: string[]; durationMs: number; isPause: boolean };
export type MacroSlotConfig = { slotName: string; loopIntervalMs: number; triggerMode: number; steps: MacroStepConfig[] };
export type StudioConfig = {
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
export type ControllerConfig = StudioConfig & { errors: string[] };
export type ApplyReport = { verifiedReadback: boolean; sectionsApplied: string[]; sectionsUnchanged: string[]; sectionsSkipped: string[]; summary: string };

export const REMAP_BUTTONS = ["A", "B", "X", "Y", "LB", "RB", "LT", "RT", "D-pad Down", "D-pad Up", "D-pad Right", "D-pad Left", "L3", "R3", "View", "Menu"];
// Buttons the X20 Pro turbo record supports (HostMenu kind 4 list order).
export const TURBO_BUTTONS = ["A", "B", "X", "Y", "LB", "RB", "LT", "RT", "D-pad Down", "D-pad Up", "D-pad Right", "D-pad Left"];
export function turboHzFromMs(ms: number): number {
  if (!ms || ms < 1) return 10;
  return Math.min(30, Math.max(1, Math.round(1000 / ms)));
}
export function turboMsFromHz(hz: number): number {
  const h = Math.min(30, Math.max(1, hz || 10));
  return Math.round(1000 / h);
}
export const CURVE_PRESETS: Record<string, { label: string; p1x: number; p1y: number; p2x: number; p2y: number }> = {
  default: { label: "Default", p1x: 33, p1y: 33, p2x: 67, p2y: 67 },
  quick: { label: "Quick", p1x: 22, p1y: 42, p2x: 56, p2y: 82 },
  slow: { label: "Slow", p1x: 42, p1y: 22, p2x: 78, p2y: 54 },
  smooth: { label: "Smooth", p1x: 38, p1y: 26, p2x: 64, p2y: 74 },
  fine: { label: "Fine", p1x: 46, p1y: 28, p2x: 74, p2y: 64 },
};
export function defaultCurve(): CurveConfig { return { innerDeadzone: 0, outerFull: 100, p1x: 33, p1y: 33, p2x: 67, p2y: 67 }; }
export function defaultStudioConfig(): StudioConfig {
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

export const initialStatus: ControllerStatus = {
  connected: false,
  model: null,
  address: null,
  firmware: null,
  batteryPercent: null,
  batteryLevel: null,
  charging: null,
  message: "Connect to the X20 Pro over Bluetooth to get started.",
};

export function hexToBytes(hex: string): number[] { return (hex.match(/../g) ?? []).map((s) => Number.parseInt(s, 16)); }

export type LiveInputDetail = { kind?: string; label?: string; down?: boolean; lx?: number; ly?: number; rx?: number; ry?: number };
export type LivePadState = { buttons: Set<string>; ls: string | null; rs: string | null };
export const STICK_DIR_NAMES = ["Up", "Up-Right", "Right", "Down-Right", "Down", "Down-Left", "Left", "Up-Left"];
export const MAX_RECORDED_STEPS = 42;

export function stickDirection(x: number, y: number, prefix: string): string | null {
  if (Math.hypot(x, y) < 0.5) return null;
  const deg = ((Math.atan2(x, -y) * 180) / Math.PI + 360) % 360;
  return `${prefix} ${STICK_DIR_NAMES[Math.round(deg / 45) % 8]}`;
}
export function snap5(ms: number): number { return Math.max(5, Math.round(ms / 5) * 5); }
export function liveLabels(state: LivePadState, includeUnknown = false): string[] {
  const ordered = REMAP_BUTTONS.filter((b) => state.buttons.has(b));
  // The universal Live test shows every button the pad reports; the macro
  // recorder keeps the default so unsupported keys never enter a macro draft.
  const extra = includeUnknown
    ? Array.from(state.buttons).filter((b) => !REMAP_BUTTONS.includes(b)).sort((a, b) => a.localeCompare(b))
    : [];
  return [...ordered, ...extra, ...(state.ls ? [state.ls] : []), ...(state.rs ? [state.rs] : [])];
}
// Standard Gamepad API button indices -> labels (fallback live source).
export const GAMEPAD_BUTTON_LABELS: Record<number, string> = {
  0: "A", 1: "B", 2: "X", 3: "Y", 4: "LB", 5: "RB", 6: "LT", 7: "RT",
  8: "View", 9: "Menu", 10: "L3", 11: "R3", 12: "D-pad Up", 13: "D-pad Down", 14: "D-pad Left", 15: "D-pad Right",
  16: "Home", 17: "Capture",
};

export type ErrorExplanation = { title: string; what: string; fixes: string[] };

export function explainError(message: string): ErrorExplanation {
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
