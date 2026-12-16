export interface Colors {
  /** Window and tab bar background. */
  chrome: string;
  /** Pane background. */
  background: string;
  foreground: string;
  /** Secondary text: inactive tabs, labels. */
  muted: string;
  border: string;
  /** Focus ring, active tab marker, cursor fallback. */
  accent: string;
  cursor: string;
  selection: string;
  /** 16 ANSI colors: black, red, green, yellow, blue, magenta, cyan, white, then the bright set. */
  ansi: string[];
}

export const THEMES: Record<string, Colors> = {
  Tonight: {
    chrome: "#0b0d11",
    background: "#12151b",
    foreground: "#d7dce5",
    muted: "#7b8494",
    border: "#232832",
    accent: "#8ddb8c",
    cursor: "#8ddb8c",
    selection: "#2a4234",
    ansi: [
      "#1c2028", "#f47067", "#8ddb8c", "#f0c674", "#6cb6ff", "#c297ff", "#56d4dd", "#c5cbd6",
      "#7b8494", "#ff938a", "#a8e6a3", "#f7d58f", "#96d0ff", "#dcbdfb", "#7ee3ea", "#f0f3f8",
    ],
  },
  // Light counterpart of Tonight: warm paper background, darker ANSI colours so
  // every one stays readable on it.
  Today: {
    chrome: "#f1efea",
    background: "#fbfaf7",
    foreground: "#2b2f36",
    muted: "#6b7280",
    border: "#e3e1db",
    accent: "#1a7f45",
    cursor: "#1a7f45",
    selection: "#cfe8d5",
    ansi: [
      "#24292f", "#c8352b", "#1a7f45", "#9a6700", "#0b5cad", "#8a3fc7", "#0f7a83", "#6e7781",
      "#57606a", "#e0473b", "#2a9b5a", "#b88000", "#2f74c8", "#a45ee0", "#1d949e", "#8c959f",
    ],
  },
};

export const DEFAULT_THEME = "Tonight";

const COLOR_KEYS = ["chrome", "background", "foreground", "muted", "border", "accent", "cursor", "selection"] as const;

/** The 16 colours in the Windows Terminal scheme format, which iTerm2-Color-Schemes publishes. */
const SCHEME_ANSI = [
  "black", "red", "green", "yellow", "blue", "purple", "cyan", "white",
  "brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightPurple", "brightCyan", "brightWhite",
];

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

/**
 * Reads a theme file in this app's format (`background`, `ansi`…) or in the
 * Windows Terminal scheme format (`background`, `black`…`brightWhite`,
 * `cursorColor`, `selectionBackground`). Only hex colours are kept; anything
 * else is ignored, so a broken file can never feed the UI a bad value.
 */
export function parseTheme(raw: unknown): Partial<Colors> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const r = raw as Record<string, unknown>;
  const hex = (v: unknown) => (typeof v === "string" && HEX.test(v.trim()) ? v.trim() : undefined);
  const out: Partial<Colors> = {};
  for (const key of COLOR_KEYS) {
    const v = hex(r[key]);
    if (v) out[key] = v;
  }
  const cursor = out.cursor ?? hex(r.cursorColor);
  const selection = out.selection ?? hex(r.selectionBackground);
  if (cursor) out.cursor = cursor;
  if (selection) out.selection = selection;
  const ansi = Array.isArray(r.ansi)
    ? r.ansi.slice(0, 16).map(hex)
    : SCHEME_ANSI.map((n) => hex(r[n] ?? r[n.replace("purple", "magenta").replace("Purple", "Magenta")]));
  if (ansi.length === 16 && ansi.every(Boolean)) out.ansi = ansi as string[];
  return out;
}

function rgb(color: string): number[] {
  let h = color.slice(1, color.length === 9 ? 7 : undefined);
  if (h.length === 4) h = h.slice(0, 3);
  if (h.length === 3) h = [...h].map((c) => c + c).join("");
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
}

/** `a` blended toward `b` by `t` (0 = all a, 1 = all b), as #rrggbb. */
export function mix(a: string, b: string, t: number): string {
  const [x, y] = [rgb(a), rgb(b)];
  return "#" + x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, "0")).join("");
}

/**
 * Fills the colours a theme leaves out. Terminal themes only describe the
 * terminal, so the interface colours are worked out from the theme's own
 * colours; only what is still missing comes from `base`.
 */
export function completeTheme(t: Partial<Colors>, base: Colors): Colors {
  const background = t.background ?? base.background;
  const foreground = t.foreground ?? base.foreground;
  const ansi = t.ansi ?? base.ansi;
  const accent = t.accent ?? ansi[2];
  return {
    chrome: t.chrome ?? mix(background, "#000000", 0.25),
    background,
    foreground,
    muted: t.muted ?? mix(foreground, background, 0.45),
    border: t.border ?? mix(foreground, background, 0.85),
    accent,
    cursor: t.cursor ?? accent,
    selection: t.selection ?? mix(accent, background, 0.72),
    ansi,
  };
}
