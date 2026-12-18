# Clarter UI for Herdr

A layout for [Herdr](https://herdr.dev): spaces and the agents running in them in one sidebar,
and an Activity panel with your pull requests, dev servers and plan limits.

![Clarter UI](clarter-ui/preview.png)

| Layout | |
| --- | --- |
| [Clarter UI](clarter-ui/) | spaces with their agents, PR states, an Activity panel with PRs, servers and usage, a Branches panel, a Notes panel with a Markdown notepad and a To-dos tab, a + menu with one row per signed-in agent account, a ⌃Tab agent switcher, and a Files panel that edits files |

## Install

Ask your agent in Herdr to add `https://github.com/etoundi2nd/clarter-ui/tree/main/clarter-ui`,
or copy it by hand:

```sh
cp clarter-ui/layouts/clarter-ui.json ~/.config/herdr-app/layouts/
cp -R clarter-ui/mods/* ~/.config/herdr-app/mods/
herdr-app do layout.switch '{"name":"clarter-ui"}'
```

Then merge `clarter-ui/keys.json` into `~/.config/herdr-app/keys.json` for `cmd-alt-b`
(Activity panel), `cmd-alt-n` (Notes panel), the `cmd-alt` reply actions on Claude Code panes, `cmd-shift-a` (+ menu),
`cmd-shift-x` (close pane) and `ctrl-tab` (agent switcher). Needs `python3`, and `gh` signed in for the GitHub parts.
It needs no other mod. `clarter-ui/mods/clarter-ui/README.md` lists the mods; `clarter-ui/RECIPE.md` describes everything it does and assumes.

## License

MIT. The + menu, agent switcher, close dialog, `agent-name.js`, `claude-info.py` and `pr-info.py`
were copied from [Over9k](https://github.com/herunan/herdr-over9k) (MIT) and changed since.
`files-edit` is a copy of Herdr's built-in Files panel made editable.
