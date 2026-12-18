# Clarter UI

The Clarter UI layout for the Herdr app (`layouts/clarter-ui.json`) and the mods it runs on. Every
command, shortcut and piece of logic it uses lives in these mods; it doesn't depend on any other
third-party mod being installed.

| Mod | What it is |
| --- | --- |
| `clarter-ui` | sidebar, toolbar, activity, branches, notes (with the To-dos tab, `todos.js`), footer, settings (`props.role` picks the part) |
| `clarter-ui-pane` | pane header, selection bar and reply actions |
| `clarter-ui-launcher` | the + menu: start a CLI or agent (one row per signed-in account), resume a session, worktrees, add spaces |
| `clarter-ui-switcher` | ⌃Tab agent switcher, most recently used first |
| `clarter-ui-close` | asks before closing a terminal whose agent is still working (⌘⇧X) |
| `clarter-ui-server-stop` | asks before stopping a local model server (launcher's Stop row) |
| `files-edit` | the Files panel, copied from Herdr's built-in `files`: edits local files (⌘S saves) and has a right-click menu for new file, new folder, rename and delete |

Shared state is namespaced `clarter-ui.*` (`clarter-ui.projects.*`, `clarter-ui.recentAgents`, …);
caches live in `~/.cache/clarter-ui/`.

## Accounts

An agent with more than one signed-in account gets one row per account in the + menu. Claude Code:
every `~/.claude-<name>/` whose `.claude.json` has a login (`CLAUDE_CONFIG_DIR`); Codex: every
`~/.codex-<name>/` with an `auth.json` (`CODEX_HOME`). A row runs the shell command `claude-<name>` /
`codex-<name>` when one exists, else the tool with its variable set. Two folders signed in to one
email are one account: the plain command. Tools without config folders (Gemini…) are added as
commands in Layout settings → AI commands.

## Credits

Parts of Clarter UI were copied from [Over9k](https://github.com/herunan/herdr-over9k) (MIT) and
changed since:

- the + menu (`clarter-ui-launcher`, from `over9k-new-menu`) with `resume.sh`, and its server-stop dialog;
- the agent switcher (`clarter-ui-switcher`) and the close dialog with `close-plan.js` (`clarter-ui-close`);
- `agent-name.js`, `claude-info.py` and `pr-info.py`;
- the idea of one sidebar list holding spaces and their agents.
