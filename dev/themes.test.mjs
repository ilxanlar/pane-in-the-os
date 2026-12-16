// Checks theme file parsing. Run: pnpm test
import assert from "node:assert/strict";
import { THEMES, completeTheme, mix, parseTheme } from "../src/themes.ts";

const base = THEMES.Tonight;

// Windows Terminal scheme format, as iTerm2-Color-Schemes publishes it.
const scheme = {
  name: "Example", background: "#282A36", foreground: "#F8F8F2", cursorColor: "#F8F8F2",
  selectionBackground: "#44475A", black: "#21222C", red: "#FF5555", green: "#50FA7B",
  yellow: "#F1FA8C", blue: "#BD93F9", purple: "#FF79C6", cyan: "#8BE9FD", white: "#F8F8F2",
  brightBlack: "#6272A4", brightRed: "#FF6E6E", brightGreen: "#69FF94", brightYellow: "#FFFFA5",
  brightBlue: "#D6ACFF", brightPurple: "#FF92DF", brightCyan: "#A4FFFF", brightWhite: "#FFFFFF",
};
const s = parseTheme(scheme);
assert.equal(s.background, "#282A36");
assert.equal(s.cursor, "#F8F8F2");
assert.equal(s.selection, "#44475A");
assert.equal(s.ansi.length, 16);
assert.equal(s.ansi[5], "#FF79C6", "purple is ANSI magenta");
assert.equal(s.ansi[15], "#FFFFFF");

// "magenta" is accepted in place of "purple".
const m = parseTheme({ ...scheme, purple: undefined, magenta: "#123456" });
assert.equal(m.ansi[5], "#123456");

// This app's own format, partial.
const own = parseTheme({ background: "#fbfaf7", foreground: "#2b2f36", accent: "#1a7f45" });
assert.deepEqual(own, { background: "#fbfaf7", foreground: "#2b2f36", accent: "#1a7f45" });

// Anything that is not a hex colour is dropped, including CSS that could inject styles.
const bad = parseTheme({ background: "red; color: x", foreground: 12, accent: "#12", ansi: ["#000"] });
assert.deepEqual(bad, {});
assert.deepEqual(parseTheme(null), {});
assert.deepEqual(parseTheme([1, 2]), {});

// Missing interface colours come from the theme itself, not from the base theme.
const full = completeTheme(own, base);
assert.equal(full.background, "#fbfaf7");
assert.equal(full.accent, "#1a7f45");
assert.equal(full.cursor, "#1a7f45", "cursor follows the accent");
assert.equal(full.muted, mix("#2b2f36", "#fbfaf7", 0.45));
assert.deepEqual(full.ansi, base.ansi, "no ansi in the file: base ansi");
const fromScheme = completeTheme(s, base);
assert.equal(fromScheme.accent, "#50FA7B", "accent defaults to the theme's green");
for (const v of Object.values(fromScheme).flat()) assert.match(v, /^#[0-9a-f]{6,8}$/i);

// Built-in themes are complete.
for (const [name, t] of Object.entries(THEMES)) {
  assert.equal(t.ansi.length, 16, name);
  for (const v of Object.values(t).flat()) assert.match(v, /^#[0-9a-f]{6}$/i, name);
}

// mix
assert.equal(mix("#000000", "#ffffff", 0.5), "#808080");
assert.equal(mix("#fff", "#000", 0), "#ffffff");
assert.equal(mix("#00000080", "#ffffff", 1), "#ffffff");

console.log("themes: all checks passed");
