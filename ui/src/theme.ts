export type AppTheme = "obsidian" | "midnight" | "daylight" | "ember";

export type ThemeInfo = {
  id: AppTheme;
  name: string;
  description: string;
  themeColor: string;
  swatches: [string, string, string];
};

export const THEMES: ThemeInfo[] = [
  { id: "obsidian", name: "Obsidian", description: "Default dark with lime accents", themeColor: "#0b0d10", swatches: ["#0b0d10", "#13171d", "#b8f14c"] },
  { id: "midnight", name: "Midnight", description: "Deep navy with sky blue", themeColor: "#070b14", swatches: ["#070b14", "#0f1624", "#5aa9ff"] },
  { id: "daylight", name: "Daylight", description: "Bright light appearance", themeColor: "#f2f5f9", swatches: ["#f2f5f9", "#ffffff", "#267c00"] },
  { id: "ember", name: "Ember", description: "Warm dark with orange glow", themeColor: "#120d0b", swatches: ["#120d0b", "#1b1310", "#ff9f43"] },
];

const STORAGE_KEY = "easyfk.theme";

export function isAppTheme(value: unknown): value is AppTheme {
  return typeof value === "string" && THEMES.some((theme) => theme.id === value);
}

export function getStoredTheme(): AppTheme {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (isAppTheme(stored)) return stored;
  } catch {
    /* Storage may be unavailable in private contexts. */
  }
  return "obsidian";
}

export function applyTheme(theme: AppTheme) {
  const info = THEMES.find((item) => item.id === theme) ?? THEMES[0];
  document.documentElement.dataset.theme = info.id;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", info.themeColor);
  try {
    window.localStorage.setItem(STORAGE_KEY, info.id);
  } catch {
    /* Ignore storage failures; the theme still applies for this run. */
  }
}
