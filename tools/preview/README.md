# Preview collage

`collage.py` builds `clarter-ui/preview.png`: the main window on top, nine smaller screens and a
shortcuts card below. It needs Pillow (`python3 -m venv venv && venv/bin/pip install pillow`).

```sh
venv/bin/python collage.py --shots /path/to/shots
```

## Taking the shots

The repo is public, so take them in a separate demo window on public repos, never in your own one.
A demo window gets its own home and its own terminal server:

```sh
D=$PWD/demo-home
mkdir -p $D/mods $D/layouts
cp ~/.config/herdr-app/{settings,keys}.json $D/
cp ~/.config/herdr-app/layouts/clarter-ui.json $D/layouts/
cp -R ~/.config/herdr-app/mods/{clarter-ui,clarter-ui-*,files-edit} $D/mods/
HC_SESSION=demo HERDR_APP_NO_UPDATE=1 HERDR_APP_HOME=$D herdr-app &
export HERDR_APP_HOME=$D
herdr-app do layout.switch '{"name":"clarter-ui"}'
herdr-app do space.new '{"folder":"<public repo>","argv":["claude"],"task":"<a short question>"}'
```

Size the window to 1600×1000 (`window.json` bounds) so the crop boxes fit. Then take each shot
with `herdr-app shot <shots>/<name>.png`:

| File | Window state |
| --- | --- |
| `s-main.png` | an agent working, Activity panel shown (`layout.show` `panel`, `layout.select` `panel-body`/`activity`, `layout.resize` `panel` 300px) |
| `s-launcher.png` | `mod.open` `clarter-ui-launcher` |
| `s-files.png` | Files panel 620px wide with a file open in the editor |
| `s-filemenu.png` | Files panel with the right-click menu open on a file |
| `s-settings.png` | `clarter-ui.settings` |
| `s-switcher.png` | `clarter-ui.switcher` |
| `s-close.png` | `clarter-ui.close-pane` on a working agent (then Cancel) |
| `s-branches.png` | Branches panel (`layout.select` `panel-body`/`branches`) |
| `s-notes.png` | Notes panel 420px wide (`layout.select` `panel-body`/`notes`), with sample text in the demo home's `notes.md` |
| `s-todos.png` | the same panel on its To-dos tab with Completed open, with sample items in the demo home's `todos.md` (in the demo copy, start `notes.js` on `this.tab = "todos"` and `todos.js` on `this.showDone = true`) |

Before shooting:

- **Accounts.** The + menu lists your real account names and emails. In the demo copy of
  `clarter-ui-launcher/main.js`, map `this.accounts.claude` to placeholder names and
  `@….example` emails right after `findAccounts` runs.
- **Folder trust.** Accept Claude Code's trust prompt before shooting: it prints the full home
  path.
- **Opening files.** The Files editor and its right-click menu open on a click, and no command
  opens them. In the demo copy of `files-edit`, a timer that reads a JSON file and calls
  `toggle`, `show` and `openMenu` opens them for a shot.

Afterwards, kill the demo terminals (`HC_SESSION=demo hc kill <t>`), the demo window and its
`herdr-core` processes for session `demo`.
