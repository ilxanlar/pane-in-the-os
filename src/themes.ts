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
};

export const DEFAULT_THEME = "Tonight";
