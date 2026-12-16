# Pane in the OS

A small, fast terminal with tabs, split panes and a fully themeable UI.
Tauri (Rust PTY backend) + xterm.js (WebGL renderer).

## Run

```sh
pnpm install
pnpm tauri dev      # development, with hot reload
pnpm tauri build    # release app in src-tauri/target/release/bundle
```

Requires Node, pnpm and a Rust toolchain. `pnpm test` runs the theme checks.

## Shortcuts (macOS)

| Action | Keys |
| --- | --- |
| New tab / close pane / close tab | `⌘T` / `⌘W` / `⇧⌘W` |
| Split right / down | `⌘D` / `⇧⌘D` |
| Focus neighbouring pane | `⌥⌘` + arrow |
| Next / previous tab | `⌘]` / `⌘[`, or `⌃Tab` / `⌃⇧Tab` |
| Go to tab | `⌘1` … `⌘9` |
| Find / clear | `⌘F` / `⌘K` |
| Font size | `⌘+` / `⌘-` / `⌘0` |
| Settings | `⌘,` |
| Open a link | `⌘` + click (web and mail links open; file links are shown in Finder) |
| Start / end of line, delete line | `⌘←` / `⌘→` / `⌘⌫` |
| Move by word, delete word | `⌥←` / `⌥→` / `⌥⌫` |
| New line without submitting (Claude Code etc.) | `⇧Enter` |

On Linux and Windows the modifier is `Ctrl+Shift` (split down is `Ctrl+Shift+E`).
Drag the line between panes to resize; double-click it to even out those two, or use the even-out button in the bar (shown when a tab has several panes) to even out all of them.
Drop files on the window to type their paths into the focused pane.

## Configuration

Everything lives in `~/.config/pane-in-the-os/config.json`. Change it from the
settings panel (`⌘,`) or edit the file; edits apply when the window regains focus.

- `theme`: `Tonight`, `Today`, or a theme you added (see [Themes](docs/themes.md): drop a `.json` file into `~/.config/pane-in-the-os/themes/`)
- `colors`: per-color overrides on top of the theme. Terminal output uses the 16 `ansi` colors: `ls` is colored, and the stock zsh prompt shows the folder in green (`ansi[2]`) and user@host in grey (`ansi[8]`); a prompt you set yourself is left alone
- `themes`: themes kept in the config file instead of the themes folder
- `font`: family, size, line height, letter spacing, weights, `renderer` (`gpu` or `native`), `ligatures` (native renderer only)
- `spacing`: pane padding (`paddingX`, `paddingY`)
- `ui`: interface font and size, opacity of unfocused panes, `windowOpacity` (0.2–1, see-through window background), `windowBlur` (true/false, macOS frosted glass behind a see-through window)
- `cursor`, `scrollback`, `shell`, `optionIsMeta`
- `defaultPath`, `defaultCommand`: optional folder (`~` allowed) and command for every new tab and pane

## Development aids

- `PANE_CONFIG=/path/config.json` runs with a different config file.
- `PANE_SNAPSHOT=/path/out.tiff` saves an image of the window after
  `PANE_SNAPSHOT_DELAY` seconds (default 3) and quits. Useful for comparing
  font rendering changes pixel for pixel.

## Layout

- `src-tauri/src/pty.rs`: shell sessions (spawn, write, resize, kill, cwd)
- `src-tauri/src/lib.rs`: config file commands, app menu
- `src/main.ts`: tabs, pane tree, keyboard shortcuts
- `src/pane.ts`: one terminal pane
- `src/config.ts`, `src/themes.ts`, `src/settings.ts`: configuration and theming

## License

MIT, see [LICENSE](LICENSE).
