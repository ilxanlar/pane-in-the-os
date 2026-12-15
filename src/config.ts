import { invoke } from "@tauri-apps/api/core";
import { Colors, DEFAULT_THEME, THEMES } from "./themes";

export interface Config {
  /** Name of a built-in theme or of an entry in `themes`. */
  theme: string;
  /** Per-color overrides applied on top of the chosen theme. */
  colors: Partial<Colors>;
  /** Your own themes, keyed by name. Each needs every field of a theme. */
  themes: Record<string, Colors>;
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
    inactiveOpacity: 0.72,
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

export function themeNames(cfg: Config): string[] {
  return [...new Set([...Object.keys(THEMES), ...Object.keys(cfg.themes)])];
}

export function resolveColors(cfg: Config): Colors {
  const base = THEMES[DEFAULT_THEME];
  const picked = cfg.themes[cfg.theme] ?? THEMES[cfg.theme] ?? base;
  const c = { ...base, ...picked, ...cfg.colors };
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
