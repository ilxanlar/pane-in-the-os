import { Channel, invoke } from "@tauri-apps/api/core";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import { ITheme, Terminal } from "@xterm/xterm";
import { windowAlpha, type Config } from "./config";
import type { Colors } from "./themes";

export interface PaneHost {
  config: Config;
  colors: Colors;
  onPaneFocus(pane: Pane): void;
  /** The pane's title or working directory changed. */
  onPaneInfo(pane: Pane): void;
}

/** Width of the terminal scrollbar in px. xterm reserves this much on the right. */
export const SCROLLBAR_WIDTH = 4;

const isMac = navigator.platform.toLowerCase().includes("mac");


const ANSI_NAMES = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];

function xtermTheme(c: Colors, seeThrough: boolean): ITheme {
  const t: Record<string, string> = {
    // See-through: #app paints the translucent background behind the terminal.
    background: seeThrough ? "#00000000" : c.background,
    foreground: c.foreground,
    cursor: c.cursor,
    cursorAccent: c.background,
    selectionBackground: c.selection,
    // Setting a ruler width (below) would otherwise draw a line beside the scrollbar.
    overviewRulerBorder: seeThrough ? "#00000000" : c.background,
  };
  ANSI_NAMES.forEach((name, i) => {
    t[name] = c.ansi[i];
    t["bright" + name[0].toUpperCase() + name.slice(1)] = c.ansi[i + 8];
  });
  return t;
}

// The webview only resolves fonts installed for the user on a canvas that is
// in the page; a detached one silently falls back to another font. So the
// measuring canvas lives in the document, hidden.
const measureCanvas = document.createElement("canvas");
measureCanvas.style.display = "none";
document.documentElement.append(measureCanvas);
const measureCtx = measureCanvas.getContext("2d");

/**
 * The GPU renderer sizes cells in whole device pixels and always rounds the
 * font's character width down. On a 1x display that can cost most of a pixel
 * per character (7.8px becomes 7px) and the letters crowd each other. This
 * returns the one extra pixel needed to round to the nearest instead.
 */
function pixelSnap(cfg: Config): number {
  if (cfg.font.renderer !== "gpu" || !measureCtx) return 0;
  measureCtx.font = `${cfg.font.weight} ${cfg.font.size}px ${cfg.font.family}`;
  const width = measureCtx.measureText("W").width * window.devicePixelRatio;
  return width - Math.floor(width) >= 0.5 ? 1 : 0;
}

function termOptions(cfg: Config, colors: Colors) {
  return {
    fontFamily: cfg.font.family,
    fontSize: cfg.font.size,
    lineHeight: cfg.font.lineHeight,
    letterSpacing: cfg.font.letterSpacing + pixelSnap(cfg),
    fontWeight: cfg.font.weight as "400",
    fontWeightBold: cfg.font.weightBold as "600",
    cursorStyle: cfg.cursor.style,
    cursorBlink: cfg.cursor.blink,
    scrollback: cfg.scrollback,
    macOptionIsMeta: cfg.optionIsMeta,
    allowTransparency: windowAlpha(cfg) < 1,
    theme: xtermTheme(colors, windowAlpha(cfg) < 1),
  };
}

export class Pane {
  readonly el = document.createElement("div");
  readonly term: Terminal;
  /** Backend session id, or null before spawn and after exit. */
  id: number | null = null;
  cwd: string | undefined;
  /** Title the shell set via OSC 0/2. */
  title = "";

  private readonly termEl = document.createElement("div");
  private readonly fit = new FitAddon();
  private readonly search = new SearchAddon();
  private readonly observer: ResizeObserver;
  private gl: WebglAddon | null = null;
  private searchBar: HTMLDivElement | null = null;
  private opened = false;
  private disposed = false;
  private fitFrame = 0;
  private cwdTimer: number | undefined;

  constructor(
    private readonly host: PaneHost,
    private readonly startDir?: string,
  ) {
    this.cwd = startDir;
    this.el.className = "pane";
    this.termEl.className = "pane-term";
    const body = document.createElement("div");
    body.className = "pane-body";
    body.append(this.termEl);
    this.el.append(body);

    this.term = new Terminal({
      ...termOptions(host.config, host.colors),
      allowProposedApi: true,
      // xterm sizes its scrollbar from the overview ruler width.
      overviewRuler: { width: SCROLLBAR_WIDTH },
      macOptionClickForcesSelection: true,
      // Links a program marks explicitly (OSC 8), as Claude Code, ls and gcc do.
      // xterm's default for these is a browser confirm box and window.open,
      // neither of which does anything in this app.
      linkHandler: {
        activate: (event, uri) => this.openLink(event, uri),
        allowNonHttpProtocols: true,
      },
    });
    this.term.loadAddon(this.fit);
    this.term.loadAddon(this.search);
    this.term.loadAddon(new Unicode11Addon());
    this.term.unicode.activeVersion = "11";
    this.term.loadAddon(
      // Plain URLs that appear in the output.
      new WebLinksAddon((event, url) => this.openLink(event, url)),
    );
    this.term.attachCustomKeyEventHandler((e) => this.handleKey(e));

    this.term.onData((data) => this.send(data));
    this.term.onTitleChange((title) => {
      this.title = title;
      this.host.onPaneInfo(this);
    });
    this.term.onResize(({ cols, rows }) => {
      if (this.id !== null) invoke("pty_resize", { id: this.id, cols, rows }).catch(() => {});
    });

    this.el.addEventListener("mousedown", () => this.host.onPaneFocus(this));
    this.el.addEventListener("focusin", () => this.host.onPaneFocus(this));

    this.observer = new ResizeObserver(() => this.scheduleFit());
    this.observer.observe(this.termEl);
  }

  /** Opens a clicked link. Needs Cmd (Ctrl elsewhere) held, so selecting text never opens one. */
  private openLink(event: MouseEvent, url: string) {
    if (!(event.metaKey || event.ctrlKey)) return;
    invoke("open_url", { url }).catch((err) => console.warn("could not open link:", err));
  }

  /**
   * Keys that terminals on macOS conventionally translate for the shell, and
   * that xterm would otherwise send as sequences most shells don't understand.
   * Returns false when the key was handled here.
   */
  private handleKey(e: KeyboardEvent): boolean {
    if (e.type !== "keydown") return true;
    let seq = "";
    if (e.key === "Enter" && e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
      seq = "\x1b\r"; // new line without submitting, in Claude Code and similar prompts
    } else if (isMac && e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
      if (e.code === "ArrowLeft") seq = "\x1bb"; // back one word
      else if (e.code === "ArrowRight") seq = "\x1bf"; // forward one word
      else if (e.code === "Backspace") seq = "\x1b\x7f"; // delete word before the cursor
      else if (e.code === "Delete") seq = "\x1bd"; // delete word after the cursor
    }
    if (!seq) return true;
    e.preventDefault();
    this.send(seq);
    return false;
  }

  /** Inserts dropped files as shell-quoted paths, as other terminals do. */
  pastePaths(paths: string[]) {
    const quote = (p: string) => (/^[\w@%+=:,./-]+$/.test(p) ? p : `'${p.replace(/'/g, `'\\''`)}'`);
    this.term.paste(paths.map(quote).join(" ") + " ");
    this.focus();
  }

  /** Opens the terminal and starts its shell. Call once the element is in the page. */
  mount() {
    if (this.opened || this.disposed) return;
    this.opened = true;
    this.term.open(this.termEl);
    this.syncRenderer();
    this.fitNow();
    void this.spawn();
  }

  private async spawn() {
    const channel = new Channel<ArrayBuffer | number[]>();
    // The start command is typed once the shell's startup output has gone quiet,
    // so it lands on the prompt instead of being echoed ahead of it.
    let startCommand = this.host.config.defaultCommand.trim();
    let startTimer: number | undefined;
    const armStart = (delay: number) => {
      if (!startCommand) return;
      clearTimeout(startTimer);
      startTimer = window.setTimeout(() => {
        if (this.disposed || this.id === null) return;
        invoke("pty_write", { id: this.id, data: startCommand + "\r" }).catch(() => {});
        startCommand = "";
      }, delay);
    };
    channel.onmessage = (chunk) => {
      if (this.disposed) return;
      armStart(300);
      this.term.write(chunk instanceof ArrayBuffer ? new Uint8Array(chunk) : Uint8Array.from(chunk));
      this.scheduleCwdRefresh();
    };
    try {
      const id = await invoke<number>("pty_spawn", {
        cols: this.term.cols,
        rows: this.term.rows,
        cwd: this.host.config.defaultPath.trim() || this.startDir || null,
        shell: this.host.config.shell || null,
        onData: channel,
      });
      if (this.disposed) {
        invoke("pty_kill", { id }).catch(() => {});
        return;
      }
      this.id = id;
      // The size may have changed while the shell was starting.
      invoke("pty_resize", { id, cols: this.term.cols, rows: this.term.rows }).catch(() => {});
      // Covers a shell that prints nothing before reading input.
      armStart(1500);
    } catch (err) {
      this.term.write(`\x1b[31mCould not start the shell: ${String(err)}\x1b[0m\r\n`);
    }
  }

  /** Switches between xterm's WebGL renderer and its DOM renderer to match the config. */
  private syncRenderer() {
    const wantGpu = this.host.config.font.renderer === "gpu";
    if (wantGpu && !this.gl) {
      try {
        const gl = new WebglAddon();
        gl.onContextLoss(() => {
          gl.dispose();
          if (this.gl === gl) this.gl = null;
        });
        // xterm draws glyphs on a scratch canvas that it only puts in the page
        // when it first needs an uncommon glyph; the common ASCII set is drawn
        // before that. The webview resolves user-installed fonts only for
        // canvases in the page, so that first batch came out in a fallback font:
        // plain text looked different from coloured or bold text. Putting the
        // scratch canvas in the page up front makes every glyph use the real font.
        const attachScratch = () => {
          const canvas = (gl as any)._renderer?._charAtlas?._tmpCanvas as HTMLCanvasElement | undefined;
          const host = this.term.element;
          if (canvas && host && !canvas.isConnected) {
            canvas.style.display = "none";
            host.append(canvas);
          }
        };
        gl.onChangeTextureAtlas(() => {
          attachScratch();
          queueMicrotask(attachScratch);
        });
        this.term.loadAddon(gl);
        attachScratch();
        this.gl = gl;
      } catch {
        // No WebGL available: xterm keeps its DOM renderer.
      }
    } else if (!wantGpu && this.gl) {
      this.gl.dispose();
      this.gl = null;
    }
  }

  send(data: string) {
    if (this.id !== null) invoke("pty_write", { id: this.id, data }).catch(() => {});
  }

  private scheduleCwdRefresh() {
    clearTimeout(this.cwdTimer);
    this.cwdTimer = window.setTimeout(() => void this.refreshCwd(), 400);
  }

  async refreshCwd(): Promise<string | undefined> {
    if (this.id === null) return this.cwd;
    const cwd = await invoke<string | null>("pty_cwd", { id: this.id }).catch(() => null);
    if (cwd && cwd !== this.cwd) {
      this.cwd = cwd;
      this.host.onPaneInfo(this);
    }
    return this.cwd;
  }

  private scheduleFit() {
    cancelAnimationFrame(this.fitFrame);
    this.fitFrame = requestAnimationFrame(() => this.fitNow());
  }

  fitNow() {
    // A hidden tab has no size; fitting then would collapse the terminal to 2 columns.
    if (!this.opened || this.disposed || !this.termEl.offsetWidth || !this.termEl.offsetHeight) return;
    try {
      this.fit.fit();
    } catch {
      // Renderer not ready yet; the next resize will fit.
    }
  }

  applyConfig() {
    Object.assign(this.term.options, termOptions(this.host.config, this.host.colors));
    if (this.opened) this.syncRenderer();
    this.scheduleFit();
  }

  focus() {
    this.term.focus();
  }

  clear() {
    this.term.clear();
  }

  openSearch() {
    if (this.searchBar) {
      this.searchBar.querySelector("input")?.select();
      return;
    }
    const bar = document.createElement("div");
    bar.className = "search";
    const input = document.createElement("input");
    input.placeholder = "Find";
    input.spellcheck = false;
    const close = () => {
      this.search.clearDecorations();
      bar.remove();
      this.searchBar = null;
      this.focus();
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Escape") close();
      else if (e.key === "Enter") {
        if (e.shiftKey) this.search.findPrevious(input.value);
        else this.search.findNext(input.value);
      } else return;
      e.preventDefault();
    });
    input.addEventListener("input", () => this.search.findNext(input.value, { incremental: true }));
    bar.append(input);
    this.el.append(bar);
    this.searchBar = bar;
    input.focus();
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    clearTimeout(this.cwdTimer);
    cancelAnimationFrame(this.fitFrame);
    this.observer.disconnect();
    if (this.id !== null) invoke("pty_kill", { id: this.id }).catch(() => {});
    this.id = null;
    this.term.dispose();
    this.el.remove();
  }
}
