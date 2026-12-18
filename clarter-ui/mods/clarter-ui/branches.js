// The right panel's Branches tab: the repo of the focused pane (else the shown space) as a tree of
// worktrees, local branches grouped by their slash folders, stashes and submodules.
// Its right-click menu is an overlay copy of this mod; Herdr cancels an overlay's tasks right
// after it closes, so the menu hands the chosen action to the panel through shared REQUEST.
// Double-click switches to a branch; a row shows its pull requests (github.py) and its remote.
import { div, svg, image } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { spaces, panes, focused, exec, openOverlay, closeOverlay, props, shared, setShared, notify, checking, window, appHome } from "herdr";
import { C, ICON, AUTO, stop } from "./tokens.js";
import { togglePanel, panelShown } from "./workspace.js";
import { LIFECYCLE } from "./github.js";

const REQUEST = "clarter-ui.branches.request";
const PINNED = ["main", "master", "develop", "development", "trunk"];
const SECTIONS = [["worktrees", "Worktrees"], ["branches", "Branches"], ["stashes", "Stashes"], ["submodules", "Submodules"]];

const git = (args, cwd, on, timeout) =>
    exec("git", ["--no-optional-locks", "-c", "color.ui=false", ...args], { cwd, on, timeout })
        .catch((e) => ({ code: -1, stdout: "", stderr: String(e) }));
const base = (p) => p.replace(/\/+$/, "").split("/").pop();
const json = (r) => { try { return r?.code === 0 ? JSON.parse(r.stdout || "null") : null; } catch { return null; } };

// git@host:owner/repo.git, ssh://git@host/owner/repo, https://host/owner/repo.git → https://host/owner/repo
function webUrl(url) {
    const m = /^(?:[\w.-]+@([^:/]+):|(?:ssh|https?|git):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/)(.+?)(?:\.git)?\/?$/.exec(url ?? "");
    return m ? `https://${m[1] ?? m[2]}/${m[3]}` : null;
}
const slugOf = (web) => /^https:\/\/github\.com\/([^/]+\/[^/]+)$/.exec(web ?? "")?.[1] ?? null;

function location() {
    const space = spaces().find((s) => s.active), f = focused();
    const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
    return { cwd: pane?.cwd || space?.folder || null, on: space?.machine ?? null };
}

async function readRepo({ cwd, on }) {
    if (!cwd) return { error: "No folder" };
    const top = await git(["rev-parse", "--show-toplevel"], cwd, on);
    if (top.code !== 0) return { error: "Not a git repository" };
    const root = top.stdout.trim();
    const [wt, refs, st, sm, rem] = await Promise.all([
        git(["worktree", "list", "--porcelain"], root, on),
        git(["for-each-ref", "--format=%(refname:lstrip=2)%00%(upstream:lstrip=2)%00%(upstream:track,nobracket)%00%(HEAD)%00%(worktreepath)%00%(upstream:remotename)%00%(upstream:remoteref)", "refs/heads"], root, on),
        git(["stash", "list", "--format=%gd%x00%H%x00%gs"], root, on),
        git(["submodule", "status"], root, on),
        git(["remote", "-v"], root, on),
    ]);
    const remotes = {};
    for (const line of rem.stdout.split("\n")) {
        const [name, url] = line.split(/\s+/);
        if (name && !remotes[name]) remotes[name] = webUrl(url);
    }

    const branches = refs.stdout.split("\n").filter(Boolean).map((line) => {
        const [name, upstream, track, head, path, remote, remoteRef] = line.split("\0");
        const web = remote && remote !== "." && track !== "gone" ? remotes[remote] : null;
        const remoteBranch = remoteRef?.replace(/^refs\/heads\//, "") || null;
        return {
            remoteUrl: web && remoteBranch ? `${web}/tree/${remoteBranch.split("/").map(encodeURIComponent).join("/")}` : null,
            // GitHub knows a pull request by the branch's name on origin.
            prHead: remote === "origin" && remoteBranch ? remoteBranch : name,
            kind: "branch", key: `b:${name}`, name, label: base(name), path: path || null,
            upstream: upstream || null, remote: remote || null, remoteRef: remoteRef || null, gone: track === "gone",
            ahead: Number(/ahead (\d+)/.exec(track)?.[1] ?? 0), behind: Number(/behind (\d+)/.exec(track)?.[1] ?? 0),
            current: head === "*",
        };
    });
    const byName = new Map(branches.map((b) => [b.name, b]));

    const worktrees = [];
    for (const block of wt.stdout.split("\n\n")) {
        const w = {};
        for (const line of block.split("\n")) {
            const at = line.indexOf(" "), k = at < 0 ? line : line.slice(0, at), v = at < 0 ? "" : line.slice(at + 1);
            if (k === "worktree") w.path = v;
            else if (k === "branch") w.branch = v.replace(/^refs\/heads\//, "");
            else if (k === "bare") w.bare = true;
        }
        if (w.path) worktrees.push(w);
    }
    // The first entry is the main working tree: it's the repository itself, not a worktree.
    const linked = worktrees.slice(1).filter((w) => !w.bare).map((w) => {
        const b = w.branch ? byName.get(w.branch) : null;
        return {
            ...(b ?? {}), kind: "worktree", key: `w:${w.path}`, label: base(w.path), path: w.path,
            name: w.branch ?? null, current: w.path === root,
        };
    }).sort((a, b) => a.label.localeCompare(b.label));

    const stashes = st.stdout.split("\n").filter(Boolean).map((line) => {
        const [ref, sha, subject] = line.split("\0");
        return { kind: "stash", key: `s:${sha}`, ref, sha, label: subject.replace(/^On [^:]+: /, "") };
    });

    const submodules = sm.stdout.split("\n").filter(Boolean).map((line) => {
        const m = /^[ +\-U][0-9a-f]+ (.+?)(?: \(.*\))?$/.exec(line);
        return m && { kind: "submodule", key: `m:${m[1]}`, label: m[1], path: `${root}/${m[1]}` };
    }).filter(Boolean);

    return { root, on, slug: slugOf(remotes.origin), worktrees: linked, branches, stashes, submodules };
}

// What the right-click menu offers for an item, and whether each is possible.
export function branchActions(item, repo) {
    const ref = item.kind === "branch" || (item.kind === "worktree" && item.name);
    const tracking = ref && item.upstream && !item.gone;
    const pushedAs = tracking && item.remote !== "." && item.remoteRef === `refs/heads/${item.name}`;
    const deletable = item.kind === "stash" || (item.kind === "worktree" && !item.current) || (item.kind === "branch" && !item.path);
    return [
        { id: "switch", label: "Switch to", icon: "menu-switch", enabled: item.kind === "branch" && !item.current && !item.path },
        { id: "rename", label: "Rename…", icon: "menu-rename", enabled: Boolean(ref) },
        { id: "remote", label: "Open on remote", icon: "menu-external", enabled: Boolean(item.remoteUrl) },
        { id: "reveal", label: "Show in Finder", icon: "menu-finder", enabled: Boolean(item.path) && !repo.on, rule: true },
        { id: "copy", label: "Copy path", icon: "menu-copy", enabled: Boolean(item.path) },
        { id: "pull", label: "Pull", icon: "menu-pull", enabled: Boolean(tracking), rule: true },
        { id: "push", label: "Push", icon: "menu-push", enabled: Boolean(ref) && !(pushedAs && item.ahead === 0) },
        { id: "delete", label: "Delete", icon: "menu-trash", enabled: deletable, rule: true },
    ];
}

function tree(branches) {
    const root = { folders: new Map(), leaves: [] };
    for (const b of branches) {
        let node = root;
        for (const part of b.name.split("/").slice(0, -1)) {
            if (!node.folders.has(part)) node.folders.set(part, { folders: new Map(), leaves: [] });
            node = node.folders.get(part);
        }
        node.leaves.push(b);
    }
    return root;
}

export class Branches {
    init(cx) {
        this.repo = null;
        this.selected = null;
        this.picked = new Set();
        this.order = [];
        this.busy = new Set();
        this.filter = "";
        try { this.open = JSON.parse(localStorage.getItem("clarter-ui.branchesOpen") ?? "{}"); } catch { this.open = {}; }
        this.input = InputState.new({ placeholder: "Filter" });
        this.input.on("change", (_e, cx) => { this.filter = this.input.value().trim().toLowerCase(); cx.notify(); });
        this.prs = {};
        this.renaming = null;
        this.renameInput = InputState.new({ placeholder: "Branch name" });
        this.renameInput.on("submit", (_e, cx) => this.finishRename(true, cx));
        this.renameInput.on("blur", (_e, cx) => this.finishRename(false, cx));
        if (checking()) return;
        cx.timer.every(1000, (cx) => {
            const key = JSON.stringify(location());
            // Only the 5-second refresh waits for a visible window; a new location always loads,
            // or a covered window would show "Loading…" until it is uncovered.
            const due = panelShown("branches") && window()?.visible !== false && Date.now() - this.loadedAt > 5000;
            if (key !== this.loadedFor || due) this.load(cx);
        });
        cx.timer.every(150, (cx) => {
            const r = shared(REQUEST);
            if (!r) return;
            setShared(REQUEST, null);
            this.perform(r, cx);
        });
        this.load(cx);
    }

    load(cx) {
        if (this.loading) return;
        const loc = location();
        this.loading = true;
        this.loadedFor = JSON.stringify(loc);
        cx.spawn(async (cx) => {
            try { this.repo = await readRepo(loc); }
            catch (e) { this.repo = { error: String(e) }; }
            finally { this.loading = false; this.loadedAt = Date.now(); cx.notify(); }
            this.loadPrs(cx);
        });
    }

    // github.py caches for a minute, so asking on every load costs nothing.
    loadPrs(cx) {
        const r = this.repo;
        if (!r?.slug || r.on || this.loadingPrs) return;
        const heads = [...new Set(r.branches.map((b) => b.prHead))];
        if (!heads.length) return;
        this.loadingPrs = true;
        cx.spawn(async (cx) => {
            const got = json(await exec("python3", ["-I", `${appHome()}/mods/clarter-ui/github.py`, "branches", r.slug, ...heads], { timeout: 60000 }).catch(() => null));
            this.loadingPrs = false;
            if (got && this.repo?.slug === r.slug) { this.prs = got; cx.notify(); }
        });
    }

    // A long-lived branch is the head of every release PR ever opened: only its open ones count.
    prsOf(b) {
        const all = this.prs[b.prHead] ?? [];
        return PINNED.includes(b.name) ? all.filter((p) => ["open", "draft", "queued"].includes(p.lifecycle)) : all;
    }

    switchTo(b, cx) {
        if (b.kind !== "branch" || b.current) return;
        if (b.path) { notify({ title: `${b.name} is checked out in another worktree`, body: b.path, level: "info", timeout: 5000 }); return; }
        this.perform({ action: "switch", item: b, repo: { root: this.repo.root, on: this.repo.on } }, cx);
    }

    startRename(item, cx) {
        this.renaming = item;
        this.renameInput.set_value(item.name);
        this.renameInput.set_selected_range({ start: 0, end: item.name.length });
        cx.notify();
        // The input is drawn by the next render; it can only take the keyboard after that.
        cx.timer.after(30, () => this.renameInput.focus());
    }

    finishRename(apply, cx) {
        const item = this.renaming;
        if (!item) return;
        this.renaming = null;
        const name = this.renameInput.value().trim();
        cx.notify();
        if (!apply || !name || name === item.name) return;
        this.perform({ action: "rename", item, to: name, repo: { root: this.repo.root, on: this.repo.on } }, cx);
    }

    perform({ action, item, items, repo, to }, cx) {
        const { root, on } = repo;
        if (action === "delete-branches") return this.deleteBranches(items, repo, cx);
        if (action === "rename" && !to) return this.startRename(item, cx);
        if (action === "remote") { exec("open", [item.remoteUrl]).catch(() => {}); return; }
        if (action === "reveal") { exec("open", ["-R", item.path]).catch(() => {}); return; }
        if (action === "copy") {
            exec("sh", ["-c", 'printf %s "$1" | pbcopy', "copy", item.path])
                .then(() => notify({ title: "Path copied", body: item.path, level: "success", timeout: 2500 }))
                .catch(() => {});
            return;
        }
        this.busy.add(item.key);
        cx.notify();
        cx.spawn(async (cx) => {
            const label = item.name ?? item.label;
            let r, done;
            if (action === "switch") {
                // In the worktree this panel shows; one checked out elsewhere is refused by git itself.
                r = await git(["switch", item.name], root, on, 60000);
                done = `Switched to ${item.name}`;
            } else if (action === "rename") {
                r = await git(["branch", "-m", item.name, to], root, on);
                done = `Renamed ${item.name} to ${to}`;
                if (r.code === 0 && item.upstream) done += " (the remote branch keeps its name)";
            } else if (action === "pull") {
                r = item.path
                    ? await git(["pull", "--ff-only"], item.path, on, 120000)
                    : await git(["fetch", item.remote, `${item.remoteRef}:refs/heads/${item.name}`], root, on, 120000);
                done = `Pulled ${label}`;
            } else if (action === "push") {
                // Always to a remote branch of the same name: an upstream that tracks another branch
                // (a branch made from origin/develop) would otherwise receive this branch's commits.
                const remote = item.upstream && item.remote && item.remote !== "." ? item.remote : "origin";
                const same = item.upstream && !item.gone && item.remoteRef === `refs/heads/${item.name}`;
                r = await git(["push", ...(same ? [] : ["--set-upstream"]), remote, `refs/heads/${item.name}:refs/heads/${item.name}`], root, on, 120000);
                done = `Pushed ${label}`;
            } else if (action === "delete" && item.kind === "worktree") {
                r = await git(["worktree", "remove", item.path], root, on);
                done = `Removed worktree ${item.label}`;
            } else if (action === "delete" && item.kind === "branch") {
                r = await git(["branch", "-d", item.name], root, on);
                done = `Deleted ${item.name}`;
            } else if (action === "delete" && item.kind === "stash") {
                // Stash indexes shift when another is dropped; find this one by its commit.
                const list = await git(["stash", "list", "--format=%gd%x00%H"], root, on);
                const ref = list.stdout.split("\n").map((l) => l.split("\0")).find(([, sha]) => sha === item.sha)?.[0];
                r = ref ? await git(["stash", "drop", ref], root, on) : { code: 1, stderr: "This stash no longer exists." };
                done = `Dropped stash ${item.label}`;
            }
            this.busy.delete(item.key);
            if (r?.code === 0) notify({ title: done, level: "success", timeout: 3000 });
            else notify({ title: `${action[0].toUpperCase()}${action.slice(1)} failed: ${label}`, body: (r?.stderr || r?.stdout || "git failed").trim().slice(0, 600), level: "error", timeout: 10000 });
            this.loadedFor = null;
            this.load(cx);
            cx.notify();
        });
    }

    // One `git branch -d` per branch, so a refusal (unmerged, checked out) names its branch and
    // the others still go.
    deleteBranches(items, { root, on }, cx) {
        for (const b of items) this.busy.add(b.key);
        cx.notify();
        cx.spawn(async (cx) => {
            const failed = [];
            let deleted = 0;
            for (const b of items) {
                const r = await git(["branch", "-d", b.name], root, on);
                if (r.code === 0) deleted++;
                else failed.push(`${b.name}: ${(r.stderr || r.stdout).trim().split("\n")[0]}`);
                this.busy.delete(b.key);
            }
            this.picked.clear();
            if (deleted) notify({ title: `Deleted ${deleted} ${deleted === 1 ? "branch" : "branches"}`, level: "success", timeout: 3000 });
            if (failed.length) notify({ title: `${failed.length} ${failed.length === 1 ? "branch" : "branches"} not deleted`, body: failed.join("\n").slice(0, 1200), level: "error", timeout: 12000 });
            this.loadedFor = null;
            this.load(cx);
            cx.notify();
        });
    }

    // Cmd-click adds or removes a branch, Shift-click takes every shown branch from the last one
    // clicked; a plain click selects one row.
    pick(key, item, e) {
        const m = e?.modifiers ?? {};
        if (item?.kind !== "branch" || !(m.platform || m.shift)) {
            this.picked = new Set(item?.kind === "branch" ? [key] : []);
            this.selected = this.anchor = key;
            return;
        }
        if (m.shift && this.order.includes(this.anchor)) {
            const [a, b] = [this.order.indexOf(this.anchor), this.order.indexOf(key)].sort((x, y) => x - y);
            this.picked = new Set(this.order.slice(a, b + 1));
        } else {
            if (this.picked.has(key)) this.picked.delete(key); else this.picked.add(key);
            this.anchor = key;
        }
        this.selected = key;
    }

    isOpen(key, fallback) {
        return this.filter ? true : this.open[key] ?? fallback;
    }

    toggle(key, fallback, cx) {
        this.open[key] = !(this.open[key] ?? fallback);
        localStorage.setItem("clarter-ui.branchesOpen", JSON.stringify(this.open));
        cx.notify();
    }

    menu(item) {
        const repo = { root: this.repo.root, on: this.repo.on };
        if (item.kind === "branch" && this.picked.size > 1 && this.picked.has(item.key)) {
            const items = this.repo.branches.filter((b) => this.picked.has(b.key));
            const kept = items.some((b) => b.path);
            openOverlay({ mod: "clarter-ui", kind: "popup", width: 240, height: kept ? 72 : 42, props: { role: "branch-menu", items, repo } });
            return;
        }
        this.picked = new Set(item.kind === "branch" ? [item.key] : []);
        openOverlay({ mod: "clarter-ui", kind: "popup", width: 200, height: 286, props: { role: "branch-menu", item, repo } });
    }

    row({ key, depth, chevron, icon, iconColor, label, strong, end, tip, onClick, onDouble, item, extra }) {
        const selected = this.selected === key || this.picked.has(key), busy = item && this.busy.has(item.key);
        return h_flex().id(`br-${key}`).h(24).flex_none().pl(4 + depth * 14).pr(8).gap(6).items_center().rounded(6).cursor_pointer()
            .bg(selected ? C.bgRowSelected : "#00000000")
            .when(!selected, (el) => el.hover((s) => s.bg(C.bgRowHover)))
            .when(Boolean(tip), (el) => el.tooltip(tip))
            .when(busy, (el) => el.opacity(0.5))
            .on_click((e, cx) => {
                if (e.click_count === 2 && onDouble) { onDouble(cx); return; }
                this.pick(key, item, e); onClick?.(cx); cx.notify();
            })
            .when(Boolean(item), (el) => el.on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); if (!this.picked.has(key)) this.selected = this.anchor = key; this.menu(item); cx.notify(); }))
            .child(div().w(12).flex_none().when(chevron !== undefined, (el) => el.child(svg(ICON(chevron ? "tree-chevron-down" : "tree-chevron-right")).size(12).text_color(C.textTertiary))))
            .when(Boolean(icon), (el) => el.child(svg(ICON(icon)).size(14).flex_none().text_color(iconColor ?? C.textTertiary)))
            .child(this.renaming?.key === item?.key && item
                ? div().flex_1().min_w(0).h(20).px(4).rounded(4).border_1().border_color(C.borderTabActive)
                    .on_mouse_down("left", stop)
                    .on_key_down((e, cx) => { if (e.keystroke === "escape") { cx.stop_propagation(); this.finishRename(false, cx); } })
                    .child(Input.new(this.renameInput).size_full().text_size(12.5).text_color(C.textPrimary))
                : div().flex_1().min_w(0).truncate().text_size(12.5).line_height(AUTO(12.5))
                    .font_weight(strong ? 600 : 400).text_color(strong ? C.textPrimary : C.textSecondary).child(label))
            .children(extra ?? [])
            .when(Boolean(end), (el) => el.child(div().flex_none().text_size(11).text_color(C.textTertiary).child(busy ? "…" : end)));
    }

    track(b) {
        if (b.gone) return "gone";
        return [b.behind ? `${b.behind}↓` : "", b.ahead ? `${b.ahead}↑` : ""].filter(Boolean).join(" ");
    }

    matches(item) {
        return !this.filter || `${item.name ?? ""} ${item.label}`.toLowerCase().includes(this.filter);
    }

    branchRow(b, depth) {
        this.order.push(b.key);
        return this.row({
            key: b.key, depth, icon: b.current ? "tree-check" : "tree-branch", iconColor: b.current ? C.textPrimary : null,
            label: b.label, strong: b.current, end: this.track(b), item: b, onDouble: (cx) => this.switchTo(b, cx),
            extra: [this.prChip(b), this.remoteChip(b)].filter(Boolean),
            tip: [b.name, b.upstream && `→ ${b.upstream}`, b.path && `checked out in ${b.path}`, !b.current && !b.path && "Double-click to switch"].filter(Boolean).join("\n"),
        });
    }

    // The newest PR's state and number (+N for older ones); a click lists them all.
    prChip(b) {
        const prs = this.prsOf(b);
        if (!prs.length) return null;
        const life = LIFECYCLE[prs[0].lifecycle] ?? LIFECYCLE.open;
        return h_flex().id(`br-pr-${b.key}`).h(16).flex_none().px(3).gap(2).items_center().rounded(4).cursor_pointer()
            .hover((s) => s.bg(C.bgRowSelected))
            .tooltip(prs.map((p) => `#${p.number} ${p.title} (${p.lifecycle})`).join("\n"))
            .on_mouse_down("left", (e, cx) => {
                cx.stop_propagation();
                openOverlay({
                    mod: "clarter-ui", kind: "popup", at: e.position, width: 340, height: Math.min(30 + prs.length * 40 + 8, 440),
                    props: { role: "prlist", prs, folder: b.path ?? this.repo.root, title: `Pull requests of ${b.label}` },
                });
            })
            .child(image(ICON(life.icon)).size(10).flex_none())
            .child(div().text_size(10).line_height("12px").text_color(life.color).child(String(prs[0].number)))
            .when(prs.length > 1, (el) => el.child(div().text_size(10).line_height("12px").text_color(C.textMuted).child(`+${prs.length - 1}`)))
            .child(image(ICON("chevron-down")).size(8).flex_none());
    }

    remoteChip(b) {
        if (!b.remoteUrl) return null;
        return div().id(`br-remote-${b.key}`).size(16).flex_none().rounded(4).cursor_pointer().relative()
            .hover((s) => s.bg(C.bgRowSelected))
            .tooltip(`Open ${b.upstream} on the remote`)
            .on_mouse_down("left", stop)
            .on_click((_e, cx) => { cx.stop_propagation(); exec("open", [b.remoteUrl]).catch(() => {}); })
            .child(svg(ICON(/github\.com/.test(b.remoteUrl) ? "github" : "menu-external")).size(10).absolute().left(3).top(3).text_color(C.textTertiary));
    }

    // Folders first, then branches; at the top, the long-lived branches come before both.
    folderRows(node, path, depth, out) {
        const leaves = node.leaves.filter((b) => this.matches(b)).sort((a, b) => a.label.localeCompare(b.label));
        const pinned = depth === 1 ? PINNED.flatMap((n) => leaves.filter((b) => b.name === n)) : [];
        for (const b of pinned) out.push(this.branchRow(b, depth));
        for (const [name, child] of [...node.folders].sort(([a], [b]) => a.localeCompare(b))) {
            const key = `f:${path}${name}`, inner = [];
            this.folderRows(child, `${path}${name}/`, depth + 1, inner);
            if (this.filter && !inner.length) continue;
            const open = this.isOpen(key, false);
            out.push(this.row({ key, depth, chevron: open, icon: open ? "tree-folder-open" : "tree-folder", label: name, onClick: (cx) => this.toggle(key, false, cx) }));
            if (open) out.push(...inner);
        }
        for (const b of leaves) if (!pinned.includes(b)) out.push(this.branchRow(b, depth));
        return out;
    }

    sectionRows(id) {
        const r = this.repo;
        if (id === "worktrees") return r.worktrees.filter((w) => this.matches(w)).map((w) => this.row({
            key: w.key, depth: 1, icon: "tree-folder", label: w.label, strong: w.current, end: w.name ? this.track(w) : "detached", item: w,
            tip: [w.path, w.name && `on ${w.name}`].filter(Boolean).join("\n"),
        }));
        if (id === "branches") return this.folderRows(tree(r.branches), "", 1, []);
        if (id === "stashes") return r.stashes.filter((s) => this.matches(s)).map((s) => this.row({ key: s.key, depth: 1, icon: "tree-archive", label: s.label, tip: s.ref, item: s }));
        return r.submodules.filter((m) => this.matches(m)).map((m) => this.row({ key: m.key, depth: 1, icon: "tree-box", label: m.label, tip: m.path, item: m }));
    }

    body() {
        if (!this.repo) return [div().p(8).text_size(11).text_color(C.textMuted).child("Loading…")];
        if (this.repo.error) return [div().p(8).text_size(11).text_color(C.textMuted).child(this.repo.error)];
        const out = [];
        this.order = [];
        for (const [id, title] of SECTIONS) {
            const rows = this.sectionRows(id), key = `r:${id}`;
            if (this.filter && !rows.length) continue;
            const open = this.isOpen(key, id !== "submodules");
            out.push(this.row({ key, depth: 0, chevron: open, label: title, strong: false, end: rows.length && !open ? String(rows.length) : null, onClick: (cx) => this.toggle(key, id !== "submodules", cx) }));
            if (open) out.push(...rows);
        }
        if (this.filter && !out.length) out.push(div().p(8).text_size(11).text_color(C.textMuted).child("Nothing matches."));
        return out;
    }

    render() {
        return v_flex().id("branches-root").size_full().bg(C.bgSidebar)
            .child(div().w_full().h(29).flex_none().relative().border_b(1).border_color(C.borderSubtle)
                .child(div().absolute().left(16).top(7).text_size(12).line_height(AUTO(12)).font_weight(500).text_color(C.textSecondary).child("Branches"))
                .child(div().id("branches-refresh").absolute().right(37).top(4).size(20).rounded(5).cursor_pointer().hover((s) => s.bg(C.bgRowSelected))
                    .tooltip("Refresh")
                    .on_click((_e, cx) => { this.loadedFor = null; this.load(cx); cx.notify(); })
                    .child(svg(ICON("tree-refresh")).size(12).absolute().left(4).top(4).text_color(C.textSecondary)
                        .when(Boolean(this.loading), (el) => el.spin(900))))
                .child(div().id("branches-close").absolute().right(13).top(4).size(20).rounded(5).cursor_pointer().hover((s) => s.bg(C.bgRowSelected))
                    .tooltip("Hide Branches")
                    .on_click(() => togglePanel("branches"))
                    .child(svg(ICON("tree-branch")).size(13).absolute().left(3.5).top(3.5).text_color(C.textSecondary))))
            .child(h_flex().mx(8).mt(8).h(28).flex_none().px(8).gap(6).items_center().rounded(6).border_1().border_color(C.borderTabActive)
                .child(svg(ICON("tree-search")).size(12).flex_none().text_color(C.textTertiary))
                .child(Input.new(this.input).flex_1().h_full().text_size(12).text_color(C.textPrimary)))
            .child(v_flex().id("branches-body").flex_1().min_h(0).overflow_y_scrollbar().px(6).pt(6).pb(12)
                .children(this.body()));
    }
}

// The popup a right-click on an item opens (an overlay copy of this mod, props.role "branch-menu").
export class BranchMenu {
    init() {
        this.armed = false;
    }

    render(cx) {
        const p = props() ?? {}, item = p.item ?? {};
        const close = () => closeOverlay(p.overlay);
        if (p.items) return this.many(p, close);
        const choose = (a, cx) => {
            if (!a.enabled) return;
            if (a.id === "delete" && !this.armed) { this.armed = true; cx.notify(); return; }
            setShared(REQUEST, { action: a.id, item, repo: p.repo, at: Date.now() });
            close();
        };
        return v_flex().id("branch-menu").w_full().min_h(0).p(5).bg("#1f2225").text_size(12.8)
            .children(branchActions(item, p.repo ?? {}).map((a, i) => {
                const danger = a.id === "delete" && this.armed;
                return v_flex()
                    .when(i > 0 && Boolean(a.rule), (el) => el.child(div().mx(7).my(4).h(1).bg("#363a3f")))
                    .child(h_flex().id(`bm-${a.id}`).h(31).px(8).gap(9).rounded(7).items_center()
                        .text_color(danger ? C.statusError : "#e3e4e6")
                        .when(!a.enabled, (el) => el.opacity(0.4))
                        .when(a.enabled, (el) => el.cursor_pointer().hover((s) => s.bg("#2d3034")))
                        .on_click((_e, cx) => choose(a, cx))
                        .child(svg(ICON(a.icon)).size(14).flex_none().text_color(danger ? C.statusError : "#adb0b4"))
                        .child(div().flex_1().child(danger ? `Delete ${item.kind === "stash" ? "stash" : item.name ?? item.label}?` : a.label)));
            }));
    }

    // Several branches picked: one item deletes the ones not checked out anywhere.
    many(p, close) {
        const gone = p.items.filter((b) => !b.path), kept = p.items.length - gone.length;
        const n = `${gone.length} ${gone.length === 1 ? "branch" : "branches"}`;
        const danger = this.armed;
        return v_flex().id("branch-menu").w_full().min_h(0).p(5).bg("#1f2225").text_size(12.8)
            .child(h_flex().id("bm-delete-many").h(31).px(8).gap(9).rounded(7).items_center()
                .text_color(danger ? C.statusError : "#e3e4e6")
                .when(!gone.length, (el) => el.opacity(0.4))
                .when(gone.length > 0, (el) => el.cursor_pointer().hover((s) => s.bg("#2d3034")))
                .on_click((_e, cx) => {
                    if (!gone.length) return;
                    if (!this.armed) { this.armed = true; cx.notify(); return; }
                    setShared(REQUEST, { action: "delete-branches", items: gone, repo: p.repo, at: Date.now() });
                    close();
                })
                .child(svg(ICON("menu-trash")).size(14).flex_none().text_color(danger ? C.statusError : "#adb0b4"))
                .child(div().flex_1().child(danger ? `Delete ${n}?` : `Delete ${n}`)))
            .when(kept > 0, (el) => el.child(div().px(8).pt(4).text_size(11).text_color(C.textTertiary)
                .child(`${kept} checked out in a worktree, kept`)));
    }
}
