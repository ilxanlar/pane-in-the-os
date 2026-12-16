import { invoke } from "@tauri-apps/api/core";
import { Colors, DEFAULT_THEME, THEMES, completeTheme, parseTheme } from "./themes";

export interface Config {
  /** Name of a built-in theme, a theme file, or an entry in `themes`. */
  theme: string;
  /** Per-color overrides applied on top of the chosen theme. */
  colors: Partial<Colors>;
  /** Your own themes, keyed by name. Colours left out are worked out from the rest. */
  themes: Record<string, Partial<Colors>>;
  font: {
    family: string;
    size: number;
    lineHeight: number;
    letterSpacing: number;
    weight: string;
    weightBold: string;
    /**
     * "gpu" is fastest and snaps every character to the pixel grid.
     * "native" lays text out like other macOS apps and supports ligatures.
     */
    renderer: "gpu" | "native";
    /** Programming ligatures such as => and !=. Native renderer only. */
    ligatures: boolean;
  };
  ui: {
    fontFamily: string;
    fontSize: number;
    /** Opacity of panes that do not have focus, 0.3 to 1. */
    inactiveOpacity: number;
    /** Opacity of the window background, 0.2 to 1. Text stays solid. */
    windowOpacity: number;
    /** Frosted-glass blur behind a see-through window. macOS only. */
    windowBlur: boolean;
  };
  spacing: {
    /** Pane padding, left and right. */
    paddingX: number;
    /** Pane padding, top and bottom. */
    paddingY: number;
  };
  cursor: { style: "block" | "bar" | "underline"; blink: boolean };
  scrollback: number;
  /** Shell to run. Empty means your login shell. */
  shell: string;
  /** Folder new tabs and panes start in. Empty means: where the current pane is. */
  defaultPath: string;
  /** Command typed into each new tab and pane once its shell is up. Empty means none. */
  defaultCommand: string;
  optionIsMeta: boolean;
}

export const DEFAULTS: Config = {
  theme: DEFAULT_THEME,
  colors: {},
  themes: {},
  font: {
    family: "JetBrains Mono, SF Mono, Menlo, Monaco, monospace",
    size: 13,
    lineHeight: 1.25,
    letterSpacing: 0,
    weight: "400",
    weightBold: "600",
    renderer: "gpu",
    ligatures: false,
  },
  ui: {
    fontFamily: "-apple-system, BlinkMacSystemFont, Inter, Segoe UI, sans-serif",
    fontSize: 12.5,
    inactiveOpacity: 0.5,
    windowOpacity: 0.8,
    windowBlur: true,
  },
  spacing: { paddingX: 18, paddingY: 18 },
  cursor: { style: "bar", blink: true },
  scrollback: 10000,
  shell: "",
  defaultPath: "",
  defaultCommand: "",
  optionIsMeta: false,
};

type Plain = Record<string, unknown>;
const isPlain = (v: unknown): v is Plain => typeof v === "object" && v !== null && !Array.isArray(v);

/** Overlays `over` on `base`, keeping only values whose type matches the default. */
function merge<T>(base: T, over: unknown, open = false): T {
  if (!isPlain(base) || !isPlain(over)) return base;
  const out: Plain = { ...base };
  for (const [k, v] of Object.entries(over)) {
    const b = (base as Plain)[k];
    if (b === undefined) {
      if (open) out[k] = v;
    } else if (isPlain(b)) {
      // `colors` and `themes` hold keys the defaults do not list.
      out[k] = merge(b, v, k === "colors" || k === "themes");
    } else if (typeof v === typeof b && Array.isArray(v) === Array.isArray(b)) {
      out[k] = v;
    }
  }
  return out as T;
}

export function parseConfig(text: string | null): Config {
  if (!text) return structuredClone(DEFAULTS);
  try {
    const raw = JSON.parse(text);
    // Older files had a single `spacing.padding` for both directions.
    const old = raw?.spacing?.padding;
    if (typeof old === "number") {
      raw.spacing.paddingX ??= old;
      raw.spacing.paddingY ??= old;
    }
    return merge(structuredClone(DEFAULTS), raw);
  } catch {
    return structuredClone(DEFAULTS);
  }
}

/** Themes from the files in the themes folder, by name. */
let fileThemes: Record<string, Partial<Colors>> = {};
let lastThemesText: string | null = null;

/** Reads the themes folder. Returns true when its contents changed since the last read. */
export async function loadThemeFiles(): Promise<boolean> {
  const files = (await invoke<[string, string][] | null>("themes_read").catch(() => null)) ?? [];
  const text = JSON.stringify(files);
  if (text === lastThemesText) return false;
  lastThemesText = text;
  fileThemes = {};
  for (const [name, body] of files) {
    try {
      fileThemes[name] = parseTheme(JSON.parse(body));
    } catch {
      console.warn(`theme file "${name}.json" is not valid JSON`);
    }
  }
  return true;
}

export function themeNames(cfg: Config): string[] {
  return [...new Set([...Object.keys(THEMES), ...Object.keys(fileThemes), ...Object.keys(cfg.themes)])];
}

export function resolveColors(cfg: Config): Colors {
  const base = THEMES[DEFAULT_THEME];
  // Order: themes in the config file, then theme files, then built-in themes.
  const own = cfg.themes[cfg.theme] ? parseTheme(cfg.themes[cfg.theme]) : fileThemes[cfg.theme];
  const picked = own ? completeTheme(own, base) : (THEMES[cfg.theme] ?? base);
  const c = { ...picked, ...cfg.colors };
  if (!Array.isArray(c.ansi) || c.ansi.length < 16) c.ansi = base.ansi;
  return c;
}

let lastText = "";
let saveTimer: number | undefined;

export async function loadConfig(): Promise<Config> {
  const text = await invoke<string | null>("config_read").catch(() => null);
  const cfg = parseConfig(text);
  lastText = text ?? "";
  if (text === null) saveConfig(cfg);
  return cfg;
}

/** Re-reads the file and returns a config only if it changed on disk. */
export async function reloadIfChanged(): Promise<Config | null> {
  const text = await invoke<string | null>("config_read").catch(() => null);
  if (text === null || text === lastText) return null;
  lastText = text;
  return parseConfig(text);
}

export function saveConfig(cfg: Config) {
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    const text = JSON.stringify(cfg, null, 2) + "\n";
    lastText = text;
    invoke("config_write", { contents: text }).catch((e) => console.error("config save failed", e));
  }, 250);
}

/** Window background opacity, kept in range whatever the config file says. */
export function windowAlpha(cfg: Config): number {
  const v = cfg.ui.windowOpacity;
  return Number.isFinite(v) ? Math.min(1, Math.max(0.2, v)) : 1;
}
