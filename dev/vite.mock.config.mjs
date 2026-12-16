import { readFileSync } from "node:fs";
import { homedir } from "node:os";
// Start the preview from the real settings so it looks like the app does.
let seed = null;
try { seed = readFileSync(homedir() + "/.config/pane-in-the-os/config.json", "utf8"); } catch {}
const mock = `
(() => {
  const cbs = new Map(); let n = 1; let ptyId = 0; const chans = new Map();
  const enc = new TextEncoder();
  const say = (id, text) => { const c = chans.get(id); c.fn({ message: Array.from(enc.encode(text)), index: c.i++ }); };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
    transformCallback(fn) { const id = n++; cbs.set(id, fn); return id; },
    unregisterCallback(id) { cbs.delete(id); },
    async invoke(cmd, args) {
      (window.__calls ||= []).push([cmd, cmd === "open_url" ? args.url : cmd === "pty_write" ? args.data : null]);
      if (cmd === "config_read") return localStorage.getItem("cfg") ?? ${JSON.stringify(seed)};
      if (cmd === "config_write") { localStorage.setItem("cfg", args.contents); return; }
      if (cmd === "config_path") return "/Users/me/.config/pane-in-the-os/config.json";
      if (cmd === "pty_spawn") {
        const id = ++ptyId; chans.set(id, { fn: cbs.get(args.onData.id), i: 0 });
        setTimeout(() => say(id, "\\x1b[32m~/projects/demo\\x1b[0m \\x1b[34mmain\\x1b[0m\\r\\n\\x1b[35m❯\\x1b[0m ls -la\\r\\n\\x1b[34msrc\\x1b[0m  \\x1b[34msrc-tauri\\x1b[0m  package.json  \\x1b[33mREADME.md\\x1b[0m  \\x1b[31merror.log\\x1b[0m\\r\\npane " + id + " size " + args.cols + "x" + args.rows + "\\r\\nplain https://example.com/plain here\\r\\nmarked \\x1b]8;;https://example.com/osc8\\x07click me\\x1b]8;;\\x07 end\\r\\n\\x1b[35m❯\\x1b[0m "), 30);
        return id;
      }
      if (cmd === "pty_write") { say(args.id, args.data === "\\r" ? "\\r\\n\\x1b[35m❯\\x1b[0m " : args.data); return; }
      if (cmd === "pty_cwd") return "/Users/me/projects/demo";
      if (cmd === "plugin:path|resolve_directory") return "/Users/me";
      if (cmd === "plugin:window|is_fullscreen") return false;
      return null;
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
})();`;
export default {
  clearScreen: false,
  server: { port: 1421, strictPort: true },
  plugins: [{ name: "mock-tauri", transformIndexHtml: (html) => html.replace("<head>", "<head><script>" + mock + "</script>") }],
};
