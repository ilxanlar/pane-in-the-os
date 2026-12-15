import { Channel, invoke } from "@tauri-apps/api/core";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import { ITheme, Terminal } from "@xterm/xterm";
import type { Config } from "./config";
import type { Colors } from "./themes";

export interface PaneHost {
  config: Config;
  colors: Colors;
  colorsFor(pane: Pane): Colors;
  onPaneFocus(pane: Pane): void;
  onPaneTitle(pane: Pane): void;
  onPaneClose(pane: Pane): void;
}

/** Width of the terminal scrollbar in px. xterm reserves this much on the right. */
export const SCROLLBAR_WIDTH = 4;

const isMac = navigator.platform.toLowerCase().includes("mac");

/** The user's home folder, shown as `~` in pane headers. Filled in shortly after start. */
let home = "";
const homeLoaded = invoke<string | null>("home_dir")
  .then((dir) => void (home = dir ?? ""))
  .catch(() => {});

const ANSI_NAMES = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];

function xtermTheme(c: Colors): ITheme {
  const t: Record<string, string> = {
    background: c.background,
    foreground: c.foreground,
    cursor: c.cursor,
    cursorAccent: c.background,
    selectionBackground: c.selection,
    // Setting a ruler width (below) would otherwise draw a line beside the scrollbar.
    overviewRulerBorder: c.background,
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
    theme: xtermTheme(colors),
  };
}

export class Pane {
  private bg = "";
  readonly el = document.createElement("div");
  readonly term: Terminal;
  /** Backend session id, or null before spawn and after exit. */
  id: number | null = null;
  cwd: string | undefined;

  private readonly termEl = document.createElement("div");
  private readonly headEl = document.createElement("div");
  private readonly titleEl = document.createElement("span");
  private readonly dirEl = document.createElement("span");
  private readonly fit = new FitAddon();
  private readonly search = new SearchAddon();
  private readonly observer: ResizeObserver;
  private gl: WebglAddon | null = null;
  private searchBar: HTMLDivElement | null = null;
  private oscTitle = "";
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
    // Each pane is a small window: a header with its title and a close
    // button, then the terminal.
    const head = this.headEl;
    head.className = "pane-head";
    this.titleEl.className = "pane-title";
    this.dirEl.className = "pane-dir";
    this.dirEl.append(document.createElement("bdi"));
    const close = document.createElement("button");
    close.className = "pane-close";
    close.title = "Close pane";
    close.textContent = "✕";
    close.addEventListener("mousedown", (e) => e.stopPropagation());
    close.onclick = () => this.host.onPaneClose(this);
    head.append(this.titleEl, this.dirEl, close);
    // Clicking the header selects the pane without taking the caret out of it.
    head.addEventListener("mousedown", (e) => {
      e.preventDefault();
      this.focus();
    });
    const body = document.createElement("div");
    body.className = "pane-body";
    body.append(this.termEl);
    this.el.append(head, body);
    this.syncHeader();
    void homeLoaded.then(() => this.syncHeader());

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
    this.term.onResize(({ cols, rows }) => {
      if (this.id !== null) invoke("pty_resize", { id: this.id, cols, rows }).catch(() => {});
    });
    this.term.onTitleChange((title) => {
      this.oscTitle = title;
      this.syncHeader();
      this.host.onPaneTitle(this);
    });

    this.el.addEventListener("mousedown", () => this.host.onPaneFocus(this));
    this.el.addEventListener("focusin", () => this.host.onPaneFocus(this));

    this.observer = new ResizeObserver(() => this.scheduleFit());
    this.observer.observe(this.termEl);
  }

  /** Header: the program's title on the left, the working directory on the right. */
  private syncHeader() {
    const dir = this.cwd ?? "";
    const short = home && (dir === home || dir.startsWith(home + "/")) ? "~" + dir.slice(home.length) : dir;
    // Many shells set a title like "user@host:~/folder". That only repeats the
    // directory, so it is treated the same as having no title at all.
    const repeats = dir !== "" && (this.oscTitle.includes(short) || this.oscTitle.includes(dir));
    const title = repeats ? "" : this.oscTitle;
    this.titleEl.textContent = title;
    // With no title from a program there is only the directory to show.
    this.headEl.classList.toggle("no-title", !title);
    this.dirEl.firstElementChild!.textContent = short;
    this.dirEl.title = dir;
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

  get title(): string {
    if (this.oscTitle) return this.oscTitle;
    if (this.cwd) return this.cwd.split("/").filter(Boolean).pop() ?? "/";
    return "shell";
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
      this.syncHeader();
      this.host.onPaneTitle(this);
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

  /** Re-reads this pane's colors; they depend on whether it is focused. */
  applyTheme() {
    const colors = this.host.colorsFor(this);
    if (colors.background === this.bg) return;
    this.bg = colors.background;
    this.el.style.setProperty("--pane-bg", colors.background);
    this.term.options.theme = xtermTheme(colors);
  }

  applyConfig() {
    const colors = this.host.colorsFor(this);
    this.bg = colors.background;
    this.el.style.setProperty("--pane-bg", colors.background);
    Object.assign(this.term.options, termOptions(this.host.config, colors));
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
