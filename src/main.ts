import "@xterm/xterm/css/xterm.css";
import "./styles.css";

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { Config, DEFAULTS, loadConfig, reloadIfChanged, resolveColors, saveConfig } from "./config";
import { Pane, PaneHost, SCROLLBAR_WIDTH } from "./pane";
import { renderSettings } from "./settings";
import type { Colors } from "./themes";

type Dir = "row" | "column";

class Split {
  constructor(
    public dir: Dir,
    public a: LayoutNode,
    public b: LayoutNode,
    public ratio = 0.5,
  ) {}
}

type LayoutNode = Pane | Split;

interface Tab {
  root: LayoutNode;
  active: Pane;
  el: HTMLDivElement;
  button: HTMLDivElement;
  label: HTMLSpanElement;
}

const isMac = navigator.userAgent.includes("Mac");
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const div = (className: string) => Object.assign(document.createElement("div"), { className });

type Rgb = [number, number, number];
const colorCtx = document.createElement("canvas").getContext("2d", { willReadFrequently: true });

/** Resolves any CSS color to RGB by letting the browser paint it. */
function toRgb(color: string): Rgb {
  if (!colorCtx) return [0, 0, 0];
  colorCtx.clearRect(0, 0, 1, 1);
  colorCtx.fillStyle = "#000";
  colorCtx.fillStyle = color;
  colorCtx.fillRect(0, 0, 1, 1);
  const [r, g, b] = colorCtx.getImageData(0, 0, 1, 1).data;
  return [r, g, b];
}

function luminance([r, g, b]: Rgb): number {
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

function mixRgb(a: Rgb, b: Rgb, t: number): string {
  const hex = a.map((v, i) => Math.round(v + (b[i] - v) * t).toString(16).padStart(2, "0"));
  return `#${hex.join("")}`;
}

function panesOf(node: LayoutNode, out: Pane[] = []): Pane[] {
  if (node instanceof Pane) out.push(node);
  else {
    panesOf(node.a, out);
    panesOf(node.b, out);
  }
  return out;
}

function replaceNode(root: LayoutNode, target: LayoutNode, next: LayoutNode): LayoutNode {
  if (root === target) return next;
  if (root instanceof Split) {
    root.a = replaceNode(root.a, target, next);
    root.b = replaceNode(root.b, target, next);
  }
  return root;
}

function parentOf(root: LayoutNode, target: LayoutNode): Split | null {
  if (root instanceof Pane) return null;
  if (root.a === target || root.b === target) return root;
  return parentOf(root.a, target) ?? parentOf(root.b, target);
}

/** Gives every pane in a run of same-direction splits an equal share. Returns the run's pane count. */
function equalize(node: LayoutNode, dir: Dir): number {
  if (node instanceof Pane || node.dir !== dir) return 1;
  const a = equalize(node.a, dir);
  const b = equalize(node.b, dir);
  node.ratio = a / (a + b);
  return a + b;
}

class App implements PaneHost {
  config: Config = structuredClone(DEFAULTS);
  colors: Colors = resolveColors(this.config);
  private dark = true;
  private recessedBg = "";

  private tabs: Tab[] = [];
  private current: Tab | null = null;
  private readonly tabsEl = $("tabs");
  private readonly workspace = $("workspace");
  private readonly settingsEl = $("settings");

  async start() {
    if (await invoke<boolean>("snapshot_mode").catch(() => false)) {
      // Snapshot runs may happen with the window hidden, where the browser never
      // fires animation frames and the terminal would stay blank.
      window.requestAnimationFrame = (cb) => window.setTimeout(() => cb(performance.now()), 16);
      window.cancelAnimationFrame = (id) => clearTimeout(id);
    }
    this.config = await loadConfig();
    this.applyConfig();
    document.body.classList.toggle("mac", isMac);

    $("new-tab").onclick = () => this.newTab();
    $("split-right").onclick = () => void this.split("row");
    $("split-down").onclick = () => void this.split("column");
    $("open-settings").onclick = () => this.toggleSettings();

    window.addEventListener("keydown", (e) => this.onKey(e), true);
    window.addEventListener("focus", () => void this.reloadConfig());
    // Character cells are sized in device pixels, so redo them when the window
    // moves between a Retina and a non-Retina display.
    matchMedia("(min-resolution: 2dppx)").addEventListener("change", () => this.applyConfig());
    await listen<number>("pty-exit", (e) => {
      const pane = this.allPanes().find((p) => p.id === e.payload);
      if (pane) {
        pane.id = null;
        this.closePane(pane);
      }
    });

    // In fullscreen macOS hides the traffic lights; our own stand-ins take over.
    const win = getCurrentWindow();
    $("win-close").onclick = () => void win.close();
    $("win-zoom").onclick = () => void win.setFullscreen(false);
    const syncFullscreen = async () =>
      document.body.classList.toggle("fullscreen", await win.isFullscreen().catch(() => false));
    void win.onResized(syncFullscreen);
    void syncFullscreen();

    // Files dragged onto the window are typed into the focused pane as paths.
    void getCurrentWebview()
      .onDragDropEvent((e) => {
        if (e.payload.type === "drop" && e.payload.paths.length) this.current?.active.pastePaths(e.payload.paths);
      })
      .catch(() => {});

    this.newTab();
  }

  // ---- config -------------------------------------------------------------

  private applyConfig() {
    const c = (this.colors = resolveColors(this.config));
    const { ui, spacing, font } = this.config;
    const vars: Record<string, string> = {
      "--chrome": c.chrome,
      "--bg": c.background,
      "--fg": c.foreground,
      "--muted": c.muted,
      "--border": c.border,
      "--accent": c.accent,
      "--selection": c.selection,
      "--ui-font": ui.fontFamily,
      "--ui-size": `${ui.fontSize}px`,
      "--inactive": String(ui.inactiveOpacity),
      "--pad-x": `${spacing.paddingX}px`,
      "--pad-y": `${spacing.paddingY}px`,
      "--sb": `${SCROLLBAR_WIDTH}px`,
      "--term-ligatures": font.ligatures ? "normal" : "none",
    };
    for (const [k, v] of Object.entries(vars)) document.documentElement.style.setProperty(k, v);
    const bg = toRgb(c.background);
    const fg = toRgb(c.foreground);
    this.dark = luminance(bg) < 0.5;
    // Unfocused panes step back: a touch darker in dark themes, tinted in light ones.
    this.recessedBg = this.dark ? mixRgb(bg, [0, 0, 0], 0.28) : mixRgb(bg, fg, 0.045);
    document.body.classList.toggle("light", !this.dark);
    for (const pane of this.allPanes()) pane.applyConfig();
  }

  /**
   * Colors for one pane. The focused pane keeps the theme background, the same
   * as the window bar; the others get a recessed one.
   */
  colorsFor(pane: Pane): Colors {
    const focused = this.tabOf(pane)?.active === pane;
    return focused ? this.colors : { ...this.colors, background: this.recessedBg };
  }

  /** Applies an edit made in the app and writes it to disk. */
  commit() {
    this.applyConfig();
    saveConfig(this.config);
  }

  private async reloadConfig() {
    const next = await reloadIfChanged();
    if (!next) return;
    this.config = next;
    this.applyConfig();
    if (!this.settingsEl.hidden) this.showSettings();
  }

  private toggleSettings() {
    if (this.settingsEl.hidden) this.showSettings();
    else this.hideSettings();
  }

  private showSettings() {
    this.settingsEl.hidden = false;
    renderSettings(this.settingsEl, this, () => this.hideSettings());
  }

  private hideSettings() {
    this.settingsEl.hidden = true;
    this.current?.active.focus();
  }

  private zoom(delta: number) {
    const size = delta === 0 ? DEFAULTS.font.size : this.config.font.size + delta;
    this.config.font.size = Math.min(32, Math.max(8, size));
    this.commit();
    if (!this.settingsEl.hidden) this.showSettings();
  }

  // ---- tabs ---------------------------------------------------------------

  private allPanes(): Pane[] {
    return this.tabs.flatMap((t) => panesOf(t.root));
  }

  private tabOf(pane: Pane): Tab | undefined {
    return this.tabs.find((t) => panesOf(t.root).includes(pane));
  }

  private newTab(cwd?: string) {
    const pane = new Pane(this, cwd ?? this.current?.active.cwd);
    const button = div("tab");
    const label = document.createElement("span");
    label.className = "tab-title";
    const close = document.createElement("button");
    close.className = "tab-close";
    close.title = "Close tab";
    close.textContent = "✕";
    button.append(label, close);

    const tab: Tab = { root: pane, active: pane, el: div("tab-view"), button, label };
    button.addEventListener("mousedown", (e) => {
      if (e.button === 0 && e.target !== close) this.selectTab(tab);
    });
    button.addEventListener("auxclick", (e) => {
      if (e.button === 1) this.closeTab(tab);
    });
    close.onclick = () => this.closeTab(tab);

    const at = this.current ? this.tabs.indexOf(this.current) + 1 : this.tabs.length;
    this.tabs.splice(at, 0, tab);
    this.tabsEl.insertBefore(button, this.tabsEl.children[at] ?? null);
    this.workspace.append(tab.el);
    this.selectTab(tab);
    this.renderTab(tab);
  }

  private selectTab(tab: Tab) {
    this.current = tab;
    for (const t of this.tabs) {
      t.el.hidden = t !== tab;
      t.button.classList.toggle("active", t === tab);
    }
    tab.button.scrollIntoView({ block: "nearest", inline: "nearest" });
    this.markFocus(tab);
    tab.active.fitNow();
    tab.active.focus();
  }

  private stepTab(delta: number) {
    if (!this.current || this.tabs.length < 2) return;
    const i = (this.tabs.indexOf(this.current) + delta + this.tabs.length) % this.tabs.length;
    this.selectTab(this.tabs[i]);
  }

  private closeTab(tab: Tab) {
    const i = this.tabs.indexOf(tab);
    if (i < 0) return;
    for (const pane of panesOf(tab.root)) pane.dispose();
    tab.el.remove();
    tab.button.remove();
    this.tabs.splice(i, 1);
    if (this.tabs.length === 0) {
      this.current = null;
      void getCurrentWindow().close();
    } else if (this.current === tab) {
      this.selectTab(this.tabs[Math.min(i, this.tabs.length - 1)]);
    }
  }

  private updateTabTitle(tab: Tab) {
    tab.label.textContent = tab.active.title;
    tab.button.title = tab.active.cwd ?? tab.active.title;
  }

  // ---- panes --------------------------------------------------------------

  private renderTab(tab: Tab) {
    const build = (node: LayoutNode): HTMLElement => {
      if (node instanceof Pane) return node.el;
      const el = div(`split ${node.dir}`);
      const a = div("cell");
      const b = div("cell");
      a.append(build(node.a));
      b.append(build(node.b));
      const setFlex = () => {
        a.style.flex = `${node.ratio} 1 0px`;
        b.style.flex = `${1 - node.ratio} 1 0px`;
      };
      setFlex();

      const divider = div("divider");
      divider.addEventListener("pointerdown", (down) => {
        down.preventDefault();
        divider.setPointerCapture(down.pointerId);
        document.body.classList.add("dragging", `dragging-${node.dir}`);
        const move = (e: PointerEvent) => {
          const r = el.getBoundingClientRect();
          const raw = node.dir === "row" ? (e.clientX - r.left) / r.width : (e.clientY - r.top) / r.height;
          node.ratio = Math.min(0.9, Math.max(0.1, raw));
          setFlex();
        };
        const up = () => {
          divider.removeEventListener("pointermove", move);
          divider.removeEventListener("pointerup", up);
          divider.removeEventListener("pointercancel", up);
          document.body.classList.remove("dragging", `dragging-${node.dir}`);
          tab.active.focus();
        };
        divider.addEventListener("pointermove", move);
        divider.addEventListener("pointerup", up);
        divider.addEventListener("pointercancel", up);
      });
      divider.addEventListener("dblclick", () => {
        node.ratio = 0.5;
        setFlex();
      });

      el.append(a, divider, b);
      return el;
    };

    tab.el.replaceChildren(build(tab.root));
    const panes = panesOf(tab.root);
    tab.el.classList.toggle("multi", panes.length > 1);
    for (const pane of panes) pane.mount();
    this.markFocus(tab);
    this.updateTabTitle(tab);
  }

  private markFocus(tab: Tab) {
    for (const pane of panesOf(tab.root)) {
      pane.el.classList.toggle("focused", pane === tab.active);
      pane.applyTheme();
    }
  }

  private async split(dir: Dir) {
    const tab = this.current;
    if (!tab) return;
    const from = tab.active;
    const cwd = await from.refreshCwd();
    if (this.current !== tab || tab.active !== from) return;
    const pane = new Pane(this, cwd);
    const added = new Split(dir, from, pane);
    tab.root = replaceNode(tab.root, from, added);
    // Share the space evenly among all panes in this row (or column), rather
    // than halving only the pane that was split.
    let run = added;
    for (let up = parentOf(tab.root, run); up && up.dir === dir; up = parentOf(tab.root, run)) run = up;
    equalize(run, dir);
    tab.active = pane;
    this.renderTab(tab);
    pane.focus();
  }

  private closePane(pane: Pane) {
    const tab = this.tabOf(pane);
    if (!tab) return;
    const parent = parentOf(tab.root, pane);
    if (!parent) {
      this.closeTab(tab);
      return;
    }
    const sibling = parent.a === pane ? parent.b : parent.a;
    tab.root = replaceNode(tab.root, parent, sibling);
    if (tab.active === pane) tab.active = panesOf(sibling)[0];
    pane.dispose();
    this.renderTab(tab);
    if (tab === this.current) tab.active.focus();
  }

  /** Moves focus to the nearest pane in the given direction. */
  private focusToward(dx: number, dy: number) {
    const tab = this.current;
    if (!tab) return;
    const from = tab.active.el.getBoundingClientRect();
    const cx = from.left + from.width / 2;
    const cy = from.top + from.height / 2;
    let best: Pane | null = null;
    let bestScore = Infinity;
    for (const pane of panesOf(tab.root)) {
      if (pane === tab.active) continue;
      const r = pane.el.getBoundingClientRect();
      const ox = r.left + r.width / 2 - cx;
      const oy = r.top + r.height / 2 - cy;
      const along = ox * dx + oy * dy;
      if (along <= 1) continue;
      // Prefer panes straight ahead: sideways distance costs double.
      const score = along + 2 * Math.abs(ox * dy + oy * dx);
      if (score < bestScore) {
        bestScore = score;
        best = pane;
      }
    }
    best?.focus();
  }

  onPaneFocus(pane: Pane) {
    const tab = this.tabOf(pane);
    if (!tab || tab.active === pane) return;
    tab.active = pane;
    this.markFocus(tab);
    this.updateTabTitle(tab);
  }

  onPaneClose(pane: Pane) {
    this.closePane(pane);
  }

  onPaneTitle(pane: Pane) {
    const tab = this.tabOf(pane);
    if (tab?.active === pane) this.updateTabTitle(tab);
  }

  // ---- keyboard -----------------------------------------------------------

  private onKey(e: KeyboardEvent) {
    if (e.key === "Escape" && !this.settingsEl.hidden) {
      this.hideSettings();
      e.preventDefault();
      return;
    }
    if (e.ctrlKey && e.code === "Tab") {
      this.stepTab(e.shiftKey ? -1 : 1);
      e.preventDefault();
      e.stopPropagation();
      return;
    }

    // macOS: Cmd. Elsewhere: Ctrl+Shift, which leaves plain Ctrl for the shell.
    const mod = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && e.shiftKey && !e.metaKey;
    if (!mod) return;
    const shift = isMac && e.shiftKey;
    const pane = this.current?.active;
    const arrows: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    };
    const inTerminal = pane !== undefined && pane.el.contains(document.activeElement);

    let handled = true;
    if (e.code in arrows && (e.altKey || !isMac)) {
      this.focusToward(...arrows[e.code]);
    } else if (isMac && inTerminal && !e.altKey && e.code === "ArrowLeft") {
      pane.send("\x01"); // start of line
    } else if (isMac && inTerminal && !e.altKey && e.code === "ArrowRight") {
      pane.send("\x05"); // end of line
    } else if (isMac && inTerminal && e.code === "Backspace") {
      pane.send("\x15"); // delete to start of line
    } else if (e.code === "KeyT") {
      this.newTab();
    } else if (e.code === "KeyW") {
      if (shift && this.current) this.closeTab(this.current);
      else if (pane) this.closePane(pane);
    } else if (e.code === "KeyD") {
      void this.split(shift ? "column" : "row");
    } else if (e.code === "KeyE" && !isMac) {
      void this.split("column");
    } else if (e.code === "BracketLeft") {
      this.stepTab(-1);
    } else if (e.code === "BracketRight") {
      this.stepTab(1);
    } else if (/^Digit[1-9]$/.test(e.code)) {
      const n = Number(e.code.slice(5));
      const tab = n === 9 ? this.tabs[this.tabs.length - 1] : this.tabs[n - 1];
      if (tab) this.selectTab(tab);
    } else if (e.code === "Comma") {
      this.toggleSettings();
    } else if (e.code === "KeyK") {
      pane?.clear();
    } else if (e.code === "KeyF") {
      pane?.openSearch();
    } else if (e.code === "Equal") {
      this.zoom(1);
    } else if (e.code === "Minus") {
      this.zoom(-1);
    } else if (e.code === "Digit0") {
      this.zoom(0);
    } else if (e.code === "KeyA" && isMac && inTerminal) {
      pane.term.selectAll();
    } else if (e.code === "KeyC" && !isMac && pane) {
      void navigator.clipboard.writeText(pane.term.getSelection());
    } else if (e.code === "KeyV" && !isMac && pane) {
      void navigator.clipboard.readText().then((text) => pane.term.paste(text));
    } else {
      handled = false;
    }

    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  }
}

// Keep the webview's own context menu out of the terminal.
window.addEventListener("contextmenu", (e) => {
  if (!(e.target instanceof HTMLInputElement)) e.preventDefault();
});

void new App().start().catch((err) => {
  document.body.textContent = `Failed to start: ${String(err)}`;
});
