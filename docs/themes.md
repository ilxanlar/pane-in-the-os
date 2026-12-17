# Themes

Pane in the OS ships with two themes, **Tonight** (dark) and **Today** (light). You can add as many as you
like by dropping theme files into a folder.

## Adding a theme

The quickest way: open Settings (`⌘,` on macOS, `Ctrl+Shift+,` elsewhere),
click **Import theme…** under Theme and pick a `.json` file. It is copied into
the themes folder and selected. Importing a file with the same name again
replaces the earlier copy.

Or by hand:

1. Create the themes folder next to your config file:

   ```sh
   mkdir -p ~/.config/pane-in-the-os/themes
   ```

2. Put a `.json` theme file in it. The file name, without `.json`, is the
   theme's name: `Nord.json` shows up as **Nord**.

3. Pick it in Settings (`⌘,` on macOS, `Ctrl+Shift+,` elsewhere), or set it in
   `~/.config/pane-in-the-os/config.json`:

   ```json
   { "theme": "Nord" }
   ```

The app reads the folder when it starts and again whenever its window gets
focus, so a new or changed file shows up as soon as you switch back to the app.
To remove a theme, delete its file.

If you run the app with `PANE_CONFIG=/path/config.json`, the themes folder is
the `themes` folder next to that file.

## Getting themes

The [iTerm2-Color-Schemes](https://github.com/mbadolato/iTerm2-Color-Schemes)
project has several hundred themes (Dracula, Nord, Solarized, Gruvbox, Tokyo
Night, Catppuccin and many more). Download any file from its
[`windowsterminal`](https://github.com/mbadolato/iTerm2-Color-Schemes/tree/master/windowsterminal)
folder and drop it in your themes folder as is.

## File formats

Two formats are accepted. Colours must be hex: `#rgb`, `#rrggbb` or
`#rrggbbaa`. Any other value is ignored and treated as missing, and a file that
is not valid JSON is skipped.

### Terminal scheme format

The format of Windows Terminal schemes, which is what iTerm2-Color-Schemes
publishes:

```json
{
  "background": "#2e3440",
  "foreground": "#d8dee9",
  "cursorColor": "#eceff4",
  "selectionBackground": "#434c5e",
  "black": "#3b4252",
  "red": "#bf616a",
  "green": "#a3be8c",
  "yellow": "#ebcb8b",
  "blue": "#81a1c1",
  "purple": "#b48ead",
  "cyan": "#88c0d0",
  "white": "#e5e9f0",
  "brightBlack": "#4c566a",
  "brightRed": "#bf616a",
  "brightGreen": "#a3be8c",
  "brightYellow": "#ebcb8b",
  "brightBlue": "#81a1c1",
  "brightPurple": "#b48ead",
  "brightCyan": "#8fbcbb",
  "brightWhite": "#eceff4"
}
```

`magenta` and `brightMagenta` work in place of `purple` and `brightPurple`.
Other keys, such as `name`, are ignored.

### Pane in the OS format

The format of the built-in theme, which also covers the interface:

| Key | What it colours |
| --- | --- |
| `chrome` | Window background behind the panes |
| `background` | Panes and the window bar |
| `foreground` | Text |
| `muted` | Secondary text: labels, the tab counter, icons |
| `border` | Lines between panes and around panels |
| `accent` | Highlights: active switches, focused fields |
| `cursor` | Terminal cursor |
| `selection` | Selected text |
| `ansi` | The 16 terminal colours, in order: black, red, green, yellow, blue, magenta, cyan, white, then the bright set |

```json
{
  "background": "#fbfaf7",
  "foreground": "#2b2f36",
  "accent": "#1a7f45"
}
```

Every key is optional. You can also mix the two formats in one file, for
example a terminal scheme with an `accent` added.

## Colours a theme leaves out

Terminal schemes only describe the terminal, so the app works out the rest
from the theme's own colours:

| Missing | Made from |
| --- | --- |
| `accent` | the theme's green (`ansi` 2) |
| `cursor` | the accent |
| `selection` | the accent, blended most of the way into the background |
| `muted` | the text colour, blended about halfway into the background |
| `border` | the text colour, blended mostly into the background |
| `chrome` | the background, a little darker |

If a theme has no `background`, `foreground` or `ansi`, those come from
Tonight.

## Changing a theme's colours

To adjust a theme without editing its file, use the colour pickers in Settings
or the `colors` key in the config. These overrides sit on top of whichever
theme is selected and are cleared when you pick another theme:

```json
{
  "theme": "Nord",
  "colors": { "accent": "#88c0d0" }
}
```

## Themes in the config file

Themes can also live in the config file itself, under `themes`, in either
format:

```json
{
  "theme": "Mine",
  "themes": {
    "Mine": { "background": "#101010", "foreground": "#e0e0e0" }
  }
}
```

When names clash, a theme in the config file wins over a theme file, and a
theme file wins over the built-in theme.
