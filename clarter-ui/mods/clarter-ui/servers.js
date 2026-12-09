// Servers per project, set in Layout settings → Servers:
//   - the "Auto discover" switch: look for bin/dev, bin/server, bin/servers (or servers.json's
//     "commands") in the current directory, the repo's top;
//   - a list of folders (relative to the repo, or absolute): a folder with a command is that one
//     server; a folder alone is searched the same way for those scripts.
// Stored in projects.json next to this file (hand-editable), keyed by the repo's GitHub slug so
// every worktree of a repo shares it, or by its top folder when it has no GitHub remote:
//   { "owner/repo": { "auto": false, "servers": [{ "dir": "backend" }, { "cmd": "pnpm dev", "dir": "app_web" }] } }
// A project with no "auto" set auto-discovers while its list is empty.
import { exec, appHome, readTextFile, writeTextFile } from "herdr";

const FILE = () => `${appHome()}/mods/clarter-ui/projects.json`;

// { key, root, name } for the repo holding `folder` (root is the folder itself outside git).
export async function projectOf(folder) {
    const r = await exec("python3", ["-I", `${appHome()}/mods/clarter-ui/github.py`, "repo", folder]).catch(() => null);
    let info = {};
    try { info = (r?.code === 0 ? JSON.parse(r.stdout || "{}") : {})[folder] ?? {}; } catch {}
    const root = info.root || folder;
    return { key: info.slug || root, root, name: (info.slug || root).split("/").pop() };
}

// The file's text, as read (null when there is none), and its parsed projects.
export async function loadProjects() {
    const text = await readTextFile(FILE()).catch(() => null);
    let all = {};
    try { all = text ? JSON.parse(text) ?? {} : {}; } catch {}
    return { text, all };
}

// The project's config, with `auto` resolved.
export function projectConfig(all, key) {
    const c = all?.[key] ?? {};
    const servers = Array.isArray(c.servers) ? c.servers.filter((s) => s?.cmd || s?.dir).map((s) => ({ cmd: s.cmd ?? "", dir: s.dir ?? "" })) : [];
    return { auto: typeof c.auto === "boolean" ? c.auto : !servers.length, servers };
}

// Applies `change(config) -> config` to the project and writes the file; returns the new state.
export async function updateProject(key, change) {
    let error;
    for (let i = 0; i < 3; i++) {
        const { text, all } = await loadProjects();
        const next = change(projectConfig(all, key));
        const out = { ...all, [key]: { auto: next.auto, servers: next.servers } };
        const body = JSON.stringify(out, null, 2) + "\n";
        try { await writeTextFile(FILE(), body, text); return { text: body, all: out }; } catch (e) { error = e; } // changed meanwhile: retry
    }
    throw error;
}

// Lists, for the folder "$1" (and with "$2" = sub, each of its immediate subfolders but hidden and
// build ones), "B<tab>dir<tab>script" per wanted executable script (the rest of the args) and
// "P<tab>dir<tab>manager" per package.json, the manager taken from its lockfile.
const SCAN = `cd "$1" || exit 0; mode=$2; shift 2
for d in . $( [ "$mode" = sub ] && for x in */; do printf '%s\\n' "\${x%/}"; done ); do
  case "$d" in node_modules|vendor|tmp|log|dist|build|coverage|public|"*") continue;; esac
  [ -d "$d" ] || continue
  for f; do [ -x "$d/$f" ] && [ ! -d "$d/$f" ] && printf 'B\\t%s\\t%s\\n' "$d" "$f"; done
  if [ -f "$d/package.json" ]; then
    if [ -f "$d/pnpm-lock.yaml" ]; then m=pnpm; elif [ -f "$d/yarn.lock" ]; then m=yarn
    elif [ -f "$d/bun.lockb" ] || [ -f "$d/bun.lock" ]; then m=bun; else m=npm; fi
    printf 'P\\t%s\\t%s\\n' "$d" "$m"
  fi
done; true`;

const join = (a, b) => (b === "." ? a : a ? `${a}/${b}` : b);

// [{ cmd, dir }] found in the folder `dir` of the repo at `root` (with `sub`, in its immediate
// subfolders too): executable bin/dev, bin/server, bin/servers (servers.json's "commands"), and a
// package.json's "dev" script (else "start"), run with the manager its lockfile names.
export async function discoverServers(root, dir = "", sub = false) {
    let wanted = ["bin/dev", "bin/server", "bin/servers"];
    try { wanted = JSON.parse(await readTextFile(`${appHome()}/mods/clarter-ui/servers.json`)).commands ?? wanted; } catch {}
    const base = serverFolder(root, { dir });
    const r = await exec("sh", ["-c", SCAN, "sh", base, sub ? "sub" : "one", ...wanted]).catch(() => null);
    const out = [];
    for (const line of (r?.stdout ?? "").split("\n").filter(Boolean)) {
        const [kind, d, what] = line.split("\t");
        if (kind === "B") { out.push({ cmd: what, dir: join(dir, d) }); continue; }
        // A folder with its own bin/dev already has its server; package.json's would be a second way in.
        if (out.some((x) => x.dir === join(dir, d))) continue;
        let scripts = {};
        try { scripts = JSON.parse(await readTextFile(`${base}/${d}/package.json`))?.scripts ?? {}; } catch {}
        const name = scripts.dev ? "dev" : scripts.start ? "start" : null;
        if (name) out.push({ cmd: what === "npm" ? `npm run ${name}` : `${what} ${name}`, dir: join(dir, d) });
    }
    return out;
}

// The project's servers: auto discover searches the repo's top and its immediate subfolders;
// then each listed folder, its command or what is found in it. "./bin/dev" and "bin/dev" are one.
export async function resolveServers(project, all) {
    const c = projectConfig(all, project.key);
    const lists = await Promise.all([
        c.auto ? discoverServers(project.root, "", true) : [],
        ...c.servers.map((e) => (e.cmd ? [e] : discoverServers(project.root, e.dir))),
    ]);
    const seen = new Set();
    return lists.flat().filter((s) => { const k = `${s.dir}\n${s.cmd.replace(/^\.\//, "")}`; return !seen.has(k) && seen.add(k); });
}

// Herdr starts a tab's argv inside the user's login, interactive shell (PATH has pnpm, bundle and
// the like), so a plain sh runs the command; the folder goes in as $0 so one command in two folders
// are two servers. Its terminal's argv is herdr's wrapper followed by ours: match ours anywhere.
export const serverArgv = (s) => ["sh", "-c", s.cmd, s.dir || "."];
export const serverFolder = (root, s) => (!s.dir ? root : s.dir.startsWith("/") ? s.dir : `${root}/${s.dir}`);
export function isServer(argv, s) {
    const want = serverArgv(s);
    for (let i = 0; argv && i + want.length <= argv.length; i++) if (want.every((x, j) => argv[i + j] === x)) return true;
    return false;
}
