import { invoke } from "@tauri-apps/api/core";
import { Config, themeNames } from "./config";
import type { Colors } from "./themes";

export interface SettingsHost {
  config: Config;
  colors: Colors;
  /** Applies and saves the config after an edit. */
  commit(): void;
  /** Asks for a theme file, adds it and switches to it. */
  importTheme(): Promise<void>;
}

type Field =
  | { kind: "number"; label: string; path: string; min: number; max: number; step: number }
  | { kind: "text"; label: string; path: string; placeholder?: string }
  | { kind: "select"; label: string; path: string; options: string[] }
  | { kind: "toggle"; label: string; path: string }
  | { kind: "color"; label: string; key: keyof Colors };

const WEIGHTS = ["300", "400", "500", "600", "700"];
const ANSI_NAMES = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];

function sections(cfg: Config): { title: string; fields: Field[] }[] {
  return [
    {
      title: "Theme",
      fields: [
        { kind: "select", label: "Theme", path: "theme", options: themeNames(cfg) },
        { kind: "color", label: "Window", key: "chrome" },
        { kind: "color", label: "Pane background", key: "background" },
        { kind: "color", label: "Text", key: "foreground" },
        { kind: "color", label: "Muted text", key: "muted" },
        { kind: "color", label: "Accent", key: "accent" },
        { kind: "color", label: "Borders", key: "border" },
        { kind: "color", label: "Cursor", key: "cursor" },
        { kind: "color", label: "Selection", key: "selection" },
      ],
    },
    {
      title: "Typography",
      fields: [
        { kind: "text", label: "Terminal font", path: "font.family" },
        { kind: "number", label: "Size", path: "font.size", min: 8, max: 32, step: 0.5 },
        { kind: "number", label: "Line height", path: "font.lineHeight", min: 1, max: 2, step: 0.05 },
        { kind: "number", label: "Letter spacing", path: "font.letterSpacing", min: -2, max: 6, step: 0.25 },
        { kind: "select", label: "Weight", path: "font.weight", options: WEIGHTS },
        { kind: "select", label: "Bold weight", path: "font.weightBold", options: WEIGHTS },
        { kind: "select", label: "Renderer", path: "font.renderer", options: ["gpu", "native"] },
        { kind: "toggle", label: "Ligatures (native only)", path: "font.ligatures" },
        { kind: "text", label: "Interface font", path: "ui.fontFamily" },
        { kind: "number", label: "Interface size", path: "ui.fontSize", min: 10, max: 18, step: 0.5 },
      ],
    },
    {
      title: "Spacing",
      fields: [
        { kind: "number", label: "Pane padding, horizontal", path: "spacing.paddingX", min: 0, max: 48, step: 1 },
        { kind: "number", label: "Pane padding, vertical", path: "spacing.paddingY", min: 0, max: 48, step: 1 },
        { kind: "number", label: "Unfocused pane opacity", path: "ui.inactiveOpacity", min: 0.3, max: 1, step: 0.05 },
        { kind: "number", label: "Window opacity", path: "ui.windowOpacity", min: 0.2, max: 1, step: 0.05 },
        { kind: "toggle", label: "Window blur", path: "ui.windowBlur" },
      ],
    },
    {
      title: "Terminal",
      fields: [
        { kind: "select", label: "Cursor", path: "cursor.style", options: ["bar", "block", "underline"] },
        { kind: "toggle", label: "Blinking cursor", path: "cursor.blink" },
        { kind: "toggle", label: "Option key as Meta", path: "optionIsMeta" },
        { kind: "number", label: "Scrollback lines", path: "scrollback", min: 0, max: 200000, step: 1000 },
        { kind: "text", label: "Shell", path: "shell", placeholder: "Login shell" },
        { kind: "text", label: "Default path", path: "defaultPath", placeholder: "Same as current pane" },
        { kind: "text", label: "Default command", path: "defaultCommand", placeholder: "None" },
      ],
    },
  ];
}

function getPath(obj: unknown, path: string): unknown {
  return path.split(".").reduce<any>((o, k) => o?.[k], obj);
}

function setPath(obj: unknown, path: string, value: unknown) {
  const keys = path.split(".");
  const last = keys.pop()!;
  keys.reduce<any>((o, k) => o[k], obj)[last] = value;
}

/** Color inputs only accept #rrggbb. */
function toHex6(color: string): string {
  if (/^#[0-9a-f]{6}$/i.test(color)) return color;
  if (/^#[0-9a-f]{3}$/i.test(color)) return "#" + [...color.slice(1)].map((c) => c + c).join("");
  if (/^#[0-9a-f]{8}$/i.test(color)) return color.slice(0, 7);
  return "#000000";
}

export function renderSettings(root: HTMLElement, host: SettingsHost, close: () => void) {
  const cfg = host.config;
  root.replaceChildren();

  const head = document.createElement("div");
  head.className = "settings-head";
  const h = document.createElement("h2");
  h.textContent = "Settings";
  const x = document.createElement("button");
  x.className = "icon-btn";
  x.textContent = "✕";
  x.title = "Close";
  x.onclick = close;
  head.append(h, x);
  root.append(head);

  const body = document.createElement("div");
  body.className = "settings-body";
  root.append(body);

  for (const section of sections(cfg)) {
    const title = document.createElement("h3");
    title.textContent = section.title;
    body.append(title);

    for (const f of section.fields) {
      const row = document.createElement("label");
      row.className = "field";
      const name = document.createElement("span");
      name.textContent = f.label;
      row.append(name);

      if (f.kind === "color") {
        const input = document.createElement("input");
        input.type = "color";
        input.value = toHex6(host.colors[f.key] as string);
        input.oninput = () => {
          (cfg.colors as Record<string, string>)[f.key] = input.value;
          host.commit();
        };
        row.append(input);
      } else if (f.kind === "select") {
        const input = document.createElement("select");
        for (const o of f.options) input.add(new Option(o, o));
        input.value = String(getPath(cfg, f.path));
        input.onchange = () => {
          setPath(cfg, f.path, input.value);
          if (f.path === "theme") {
            // A new theme starts clean; keeping old overrides would mask it.
            cfg.colors = {};
            host.commit();
            renderSettings(root, host, close);
            return;
          }
          host.commit();
        };
        row.append(input);
      } else if (f.kind === "toggle") {
        const input = document.createElement("input");
        input.type = "checkbox";
        input.className = "switch";
        input.checked = Boolean(getPath(cfg, f.path));
        input.onchange = () => {
          setPath(cfg, f.path, input.checked);
          host.commit();
        };
        row.append(input);
      } else if (f.kind === "number") {
        const input = document.createElement("input");
        input.type = "number";
        input.min = String(f.min);
        input.max = String(f.max);
        input.step = String(f.step);
        input.value = String(getPath(cfg, f.path));
        input.oninput = () => {
          const v = input.valueAsNumber;
          if (Number.isNaN(v)) return;
          setPath(cfg, f.path, Math.min(f.max, Math.max(f.min, v)));
          host.commit();
        };
        row.append(input);
      } else {
        const input = document.createElement("input");
        input.type = "text";
        input.spellcheck = false;
        input.placeholder = f.placeholder ?? "";
        input.value = String(getPath(cfg, f.path) ?? "");
        input.oninput = () => {
          setPath(cfg, f.path, input.value);
          host.commit();
        };
        row.append(input);
      }
      body.append(row);
    }

    if (section.title === "Theme") {
      // The 16 ANSI colors programs print with (ls, git…): normal row, then bright.
      const label = document.createElement("span");
      label.className = "ansi-label";
      label.textContent = "Terminal colors";
      const grid = document.createElement("div");
      grid.className = "ansi";
      host.colors.ansi.slice(0, 16).forEach((color, i) => {
        const input = document.createElement("input");
        input.type = "color";
        input.value = toHex6(color);
        input.title = (i < 8 ? "" : "Bright ") + ANSI_NAMES[i % 8];
        input.setAttribute("aria-label", input.title);
        input.oninput = () => {
          const ansi = [...(cfg.colors.ansi ?? host.colors.ansi)];
          ansi[i] = input.value;
          cfg.colors.ansi = ansi;
          host.commit();
        };
        grid.append(input);
      });
      body.append(label, grid);

      const reset = document.createElement("button");
      reset.className = "text-btn";
      reset.textContent = "Reset colors to theme";
      reset.onclick = () => {
        cfg.colors = {};
        host.commit();
        renderSettings(root, host, close);
      };
      const importBtn = document.createElement("button");
      importBtn.className = "text-btn";
      importBtn.textContent = "Import theme…";
      importBtn.title = "Add a .json theme file (this app's format or a Windows Terminal / iTerm2-Color-Schemes scheme)";
      importBtn.onclick = () => void host.importTheme();
      body.append(reset, importBtn);
    }
  }

  const foot = document.createElement("div");
  foot.className = "settings-foot";
  const path = document.createElement("code");
  invoke<string>("config_path").then((p) => (path.textContent = p.replace(/^\/Users\/[^/]+/, "~")));
  const open = document.createElement("button");
  open.className = "text-btn";
  open.textContent = "Open config file";
  open.onclick = () => invoke("config_open").catch(() => {});
  const note = document.createElement("p");
  note.textContent = "Edits to the file apply when the window regains focus. The shell, default path and default command apply to new tabs and panes.";
  foot.append(path, open, note);
  body.append(foot);
}
