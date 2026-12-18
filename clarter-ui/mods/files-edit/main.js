// A lazy file browser for the focused pane's folder; local files open editable, cmd-s saves.
// Right-click: New file, New folder, Rename, Delete (to the Trash on this computer).
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, Input, InputState } from "gpui-base";
import { spaces, panes, focused, exec, readTextFile, writeTextFile, watchFolder, theme, settings, window, props } from "herdr";

// The panels share data in one VM, but their host tasks belong to separate copies.
const scans = globalThis[Symbol.for("herdr.repoStatus.v2")] ??= new Map();

async function repoStatus(root, on, { after, visiting, urgent, allowInactive }, cx, current) {
  const repo = JSON.stringify([on, root]), now = Date.now();
  for (const [key, scan] of scans) {
    if (scan.pollAt <= now || (!scan.pollAt && scan.task.is_done())) scans.delete(key);
  }
  while (current()) {
    let scan = scans.get(repo);
    const pending = scan && !scan.pollAt && !scan.task.is_done();
    const reusable = scan?.status?.code === 0 && Date.now() < scan.pollAt
      && (scan.started >= after || (!urgent && Date.now() < scan.watchAt));
    if (!reusable && (!pending || (visiting && scan.started !== undefined && scan.started < after))) {
      if (!allowInactive && window()?.active === false) return null;
      const next = {};
      next.task = cx.spawn(async cx => {
        await cx.sleep(25); // Let both listeners for a watch batch join before starting Git.
        if (!allowInactive && window()?.active === false) return;
        next.started = Date.now();
        try {
          next.status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd: root, on });
        } catch (error) {
          next.error = error;
        } finally {
          const finished = Date.now(), duration = finished - next.started;
          const delay = duration < 500 ? 0 : Math.min(60000, 5 * duration);
          next.watchAt = finished + delay;
          next.pollAt = finished + Math.max(10000, delay);
          if (next.status?.code !== 0 && scans.get(repo) === next) scans.delete(repo);
        }
      });
      scans.set(repo, next);
      scan = next;
    }
    // Resume through our own host task, so another copy's close cannot cancel our follow-up work.
    while (current() && !scan.pollAt && !scan.task.is_done()) await cx.sleep(50);
    if (!current()) return null;
    if (!scan.pollAt) continue; // The scanning copy closed or reloaded.
    return scan;
  }
  return null;
}

function location() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on, space: space?.id };
}
const key = () => JSON.stringify(location());
const under = (root, path) => `${root.endsWith("/") ? root : root + "/"}${path}`;
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
const PER_FOLDER = 500, TOTAL = 5000;
const parentOf = (path) => path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
const nameOf = (path) => path.split("/").pop();
const badName = (name) => !name || name === "." || name === ".." || name.includes("/") || name.includes("\0");
// Each refuses to replace something already there.
const OPS = {
  file: '[ -e "$1" ] && { echo "Already exists" >&2; exit 1; }; : > "$1"',
  folder: 'mkdir -- "$1"',
  rename: '[ -e "$2" ] && { echo "Already exists" >&2; exit 1; }; mv -- "$1" "$2"',
  remove: 'rm -rf -- "$1"',
};

async function directory(path, on) {
  const windowsDirectory = async () => {
    // Windows PowerShell otherwise uses the console code page; exec decodes UTF-8.
    // Links keep directory attributes even when dangling; check their target.
    // Other reparse points (OneDrive's folders) have no LinkType and are folders.
    // PowerShell reads curly single quotes as quotes too, so they're doubled like '.
    const r = await exec("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p) @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object { @{ name=$_.Name; dir=($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))) } }) | ConvertTo-Json -Compress } '" + path.replace(/['‘’‚‛]/g, "$&$&") + "'"], { on });
    if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
    const result = JSON.parse(r.stdout || "[]");
    return Array.isArray(result) ? result : [result];
  };
  if (!on && window()?.platform === "windows" && !settings()?.wsl) return windowsDirectory();
  const script = 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; test -d "$1"';
  let r;
  try { r = await exec("sh", ["-c", script, "files", path], { on }); }
  catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory();
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  return out;
}

export default class Files extends View {
  init(_props, cx) {
    this.saved = new Map();
    this.entries = new Map(); this.folders = new Set(); this.pending = new Set(); this.marks = {};
    // action: { kind: "menu" | "file" | "folder" | "rename" | "delete", path, dir, error? }; path "" is the root.
    this.action = null;
    this.nameInput = InputState.new({ placeholder: "Name" });
    this.nameInput.on("submit", (_e, cx) => this.apply(cx));
    this.nameInput.on("blur", (_e, cx) => { if (this.action && ["file", "folder", "rename"].includes(this.action.kind) && !this.action.busy) { this.action = null; cx.notify(); } });
    this.refresh(cx);
    cx.timer.every(500, cx => this.refreshIfDue(cx));
  }

  refreshIfDue(cx) {
    const active = window()?.active !== false, context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (!active || this.loading) return;
    const now = Date.now();
    if (context.catchUp || (context.dirtyAt && now >= context.watchAt) || now >= context.pollAt) this.refresh(cx);
  }

  watch(root, context, cx) {
    if (context.on || context.watch?.root === root) return;
    context.watch?.pending?.cancel();
    const watch = { root };
    context.watch = watch;
    cx.spawn(async cx => {
      try {
        while (this.context === context && context.watch === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (paths.length && context.watch === watch && this.current(context)) {
            context.dirtyAt = Date.now() + 1;
            this.refreshIfDue(cx);
          }
        }
      } catch {
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  current(context) {
    return this.context === context && key() === context.key;
  }

  async loadFolder(path, context) {
    const { on, cwd: root } = context;
    const entries = await directory(path ? under(root, path) : root, on);
    if (!this.current(context) || (path && !this.folders.has(path))) return;
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    this.entries.set(path, entries.slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used))).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)));
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
  }

  refresh(cx) {
    const { cwd, on } = location(), next = key();
    const visiting = next !== this.context?.key;
    if (visiting) {
      if (this.context) {
        this.saved.set(this.context.key, { folders: this.folders, file: this.file });
        this.context.watch?.pending?.cancel();
      }
      const saved = this.saved.get(next);
      this.context = { key: next, cwd, on, dirtyAt: 0 }; this.root = cwd; this.on = on; this.entries = new Map(); this.folders = new Set(saved?.folders);
      this.pending = new Set(); this.marks = {}; this.show(null); this.error = null; this.limited = false; this.action = null;
      this.loading = false;
      if (saved?.file) this.show(saved.file, cx);
    }
    const context = this.context;
    const now = Date.now();
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading) return;
    if (context.catchUp && !context.dirtyAt) context.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      visiting,
      urgent: visiting || context.catchUp,
      allowInactive: visiting,
    };
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 10000;
    this.loading = true;
    this.limited = false;
    cx.spawn(async cx => {
      try {
        this.watch(cwd, context, cx);
        const dirtyAtListing = context.dirtyAt;
        for (const path of ["", ...this.folders]) {
          if (!this.current(context)) return;
          await this.loadFolder(path, context);
        }
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
        if (!this.current(context)) return;
        const marks = {};
        let covered = dirtyAtListing;
        if (top?.code === 0) {
          const root = top.stdout.trim();
          const scan = await repoStatus(root, on, request, cx, () => this.context === context);
          if (!scan || !this.current(context)) return;
          const { status, started, pollAt, watchAt } = scan;
          context.lastStatus = started;
          context.pollAt = pollAt;
          context.watchAt = watchAt;
          covered = Math.min(dirtyAtListing, started);
          if (request.urgent && request.after > started) context.catchUp = true;
          if (status?.code === 0) for (const entry of status.stdout.split("\0").filter(Boolean).slice(0, TOTAL)) {
            const xy = entry.slice(0, 2);
            marks[under(root, entry.slice(3))] = xy === "??" || xy.includes("A") ? "A" : xy.includes("U") ? "U" : xy.includes("D") ? "D" : "M";
          }
        } else {
          context.watchAt = Date.now();
        }
        if (!this.current(context)) return;
        if (context.dirtyAt <= covered) context.dirtyAt = 0;
        this.marks = marks; this.error = null;
      } catch (e) { if (this.current(context)) this.error = String(e); }
      finally {
        if (this.context === context) this.loading = false;
        cx.notify();
      }
    });
  }

  toggle(path, cx) {
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) {
        this.folders.delete(folder);
        this.entries.delete(folder);
      }
    } else {
      this.folders.add(path);
      if (!this.entries.has(path) && !this.pending.has(path)) {
        const context = this.context;
        this.pending.add(path);
        cx.spawn(async cx => {
          try { await this.loadFolder(path, context); }
          catch (e) { if (this.current(context)) this.error = String(e); }
          finally { if (this.context === context) this.pending.delete(path); cx.notify(); }
        });
      }
    }
    cx.notify();
  }

  // Unsaved edits are only dropped on a second Back click, or when the focused pane moves elsewhere.
  back(cx) {
    if (this.dirty && !this.confirmDiscard) { this.confirmDiscard = true; this.notice = "Unsaved changes · click ← again to discard"; }
    else this.show(null);
    cx.notify();
  }

  save(cx) {
    if (!this.code || !this.editable || this.saving) return;
    const path = this.file, context = this.context, text = this.code.value(), expected = this.original;
    this.saving = true; this.notice = "Saving…"; cx.notify();
    cx.spawn(async cx => {
      try {
        await writeTextFile(under(context.cwd, path), text, expected);
        if (this.file !== path) return;
        this.original = text; this.dirty = this.code.value() !== text; this.confirmDiscard = false; this.notice = "Saved";
      } catch (e) {
        if (this.file === path) this.notice = `Not saved · ${String(e).includes("stale") || String(e).includes("match") ? "file changed on disk" : String(e)}`;
      } finally { this.saving = false; cx.notify(); }
    });
  }

  show(path, cx) {
    this.code?.release(); this.code = null; this.file = path; this.fileError = null;
    this.original = null; this.dirty = false; this.editable = false; this.confirmDiscard = false; this.notice = null;
    if (!path || !cx) return;
    const context = this.context, root = this.root, on = this.on;
    cx.spawn(async cx => {
      try {
        const text = await readTextFile(under(root, path), { on });
        if (this.file !== path || !this.current(context)) return;
        if (text === null) { this.fileError = "This file is no longer available"; return; }
        if (text.includes("\0")) { this.fileError = "Binary file · no text preview"; return; }
        const t = theme(), ext = path.includes(".") ? path.split(".").pop() : "txt";
        // writeTextFile has no `on`, and a truncated preview must never be written back.
        this.editable = !on && text.length <= 400000;
        this.original = text;
        if (!this.editable) this.notice = on ? "Read-only · remote machine" : "Read-only · file too large";
        this.code = EditorState.new({ language: LANG[ext] ?? ext, readonly: !this.editable,
          value: text.length > 400000 ? text.slice(0, 400000) + "\n… (file truncated)" : text,
          syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 } });
        this.code.on("change", (_e, cx) => {
          const dirty = this.code.value() !== this.original;
          if (dirty !== this.dirty || this.notice === "Saved") { this.dirty = dirty; this.confirmDiscard = false; if (this.editable) this.notice = null; cx.notify(); }
        });
      } catch { if (this.file === path && this.current(context)) this.fileError = "Cannot preview this file (binary, too large, or unreadable)"; }
      finally { cx.notify(); }
    });
  }

  openMenu(path, dir, cx) {
    this.action = { kind: "menu", path, dir };
    cx.notify();
  }

  // New file / New folder go into the folder right-clicked, else the file's own folder.
  ask(kind, cx) {
    const a = this.action;
    const path = kind === "rename" ? a.path : a.dir ? a.path : parentOf(a.path);
    if (kind !== "rename" && path && !this.folders.has(path)) this.toggle(path, cx);
    this.action = { kind, path, dir: kind === "rename" ? a.dir : true };
    const name = kind === "rename" ? nameOf(path) : "";
    this.nameInput.set_value(name);
    const dot = name.lastIndexOf(".");
    this.nameInput.set_selected_range({ start: 0, end: !a.dir && dot > 0 ? dot : name.length });
    cx.timer.after(30, () => this.nameInput.focus());
    cx.notify();
  }

  async run(op, args) {
    const r = await exec("sh", ["-c", OPS[op], "files", ...args], { on: this.on });
    if (r.code !== 0) throw new Error(r.stderr.trim() || "Failed");
  }

  apply(cx) {
    const a = this.action, context = this.context, root = this.root;
    if (!a || a.busy) return;
    const name = this.nameInput.value().trim();
    if (a.kind !== "delete" && badName(name)) { a.error = "Enter a name without /"; return cx.notify(); }
    const target = a.kind === "delete" ? a.path : a.kind === "rename" ? (parentOf(a.path) ? `${parentOf(a.path)}/${name}` : name) : (a.path ? `${a.path}/${name}` : name);
    if (a.kind === "rename" && target === a.path) { this.action = null; return cx.notify(); }
    a.busy = true; a.error = null; cx.notify();
    cx.spawn(async cx => {
      try {
        const full = under(root, a.path), dest = under(root, target);
        if (a.kind === "file" || a.kind === "folder") await this.run(a.kind, [dest]);
        else if (a.kind === "rename") await this.run("rename", [full, dest]);
        else if (this.on) await this.run("remove", [full]);
        else { const r = await exec("trash", [full]); if (r.code !== 0) throw new Error(r.stderr.trim() || "Cannot move to the Trash"); }
        if (!this.current(context)) return;
        this.moved(a.kind === "delete" ? a.path : a.kind === "rename" ? a.path : null, a.kind === "rename" ? target : null);
        this.action = null;
        await this.loadFolder(parentOf(target), context).catch(() => {});
        if (a.kind === "folder" && !this.folders.has(target)) this.toggle(target, cx);
        if (a.kind === "file") this.show(target, cx);
      } catch (e) {
        if (this.action === a) { a.busy = false; a.error = String(e.message ?? e); }
      } finally { cx.notify(); }
    });
  }

  // A path renamed (to) or deleted (to null): open folders and the file shown follow it.
  moved(from, to) {
    if (from === null) return;
    const inside = (p) => p === from || p.startsWith(from + "/");
    const move = (p) => to + p.slice(from.length);
    for (const f of [...this.folders]) if (inside(f)) { this.folders.delete(f); this.entries.delete(f); if (to) this.folders.add(move(f)); }
    if (this.file && inside(this.file)) {
      if (!to) this.show(null);
      else this.file = move(this.file);
    }
  }

  // The strip under a row (or the root's, at the top): the menu, a name being typed, or the delete question.
  strip(depth, t) {
    const a = this.action;
    const button = (id, label, fn, danger = false) => h_flex().id(`files-${id}`).h(22).px(8).flex_none().items_center().rounded(5).cursor_pointer()
      .border_1().border_color(t.border).text_size(11.5).text_color(danger ? t.ansi1 : t.muted).hover(s => s.bg(t.hover).text_color(danger ? t.ansi1 : t.foreground))
      .on_click((_e, cx) => { cx.stop_propagation(); fn(cx); }).child(label);
    const row = h_flex().pl(8 + depth * 18).pr(8).py(4).gap(6).flex_wrap().items_center().flex_none();
    let body;
    if (a.kind === "menu") body = row
      .child(button("new-file", "New file", cx => this.ask("file", cx)))
      .child(button("new-folder", "New folder", cx => this.ask("folder", cx)))
      .when(Boolean(a.path), el => el.child(button("rename", "Rename", cx => this.ask("rename", cx)))
        .child(button("delete", "Delete", cx => { this.action = { ...a, kind: "delete" }; cx.notify(); }, true)))
      .child(button("cancel", "Cancel", cx => { this.action = null; cx.notify(); }));
    else if (a.kind === "delete") body = row
      .child(div().text_size(12).text_color(t.muted).child(this.on ? `Delete ${nameOf(a.path)} for good?` : `Move ${nameOf(a.path)} to the Trash?`))
      .child(button("confirm", a.busy ? "Deleting…" : "Delete", cx => this.apply(cx), true))
      .child(button("cancel", "Cancel", cx => { this.action = null; cx.notify(); }));
    else body = row
      .child(svg(`mods/files-edit/${a.kind === "folder" || (a.kind === "rename" && a.dir) ? "folder" : "file"}.svg`).size(14).flex_none().text_color(t.muted))
      .child(div().flex_1().min_w(0).h(24).on_key_down((e, cx) => { if (e.key === "escape") { cx.stop_propagation(); this.nameInput.blur(); } })
        .child(Input.new(this.nameInput).size_full().text_size(12.5)));
    return v_flex().id("files-strip").flex_none().child(body)
      .when(Boolean(a.error), el => el.child(div().pl(8 + depth * 18).pb(4).text_size(11.5).text_color(t.ansi1).child(a.error)));
  }

  rows(prefix, depth, out, t) {
    if (out.length >= TOTAL || depth > 40) return out;
    for (const entry of this.entries.get(prefix) ?? []) {
      if (out.length >= TOTAL) break;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name, open = this.folders.has(path), mark = this.marks[under(this.root, path)];
      out.push(h_flex().id(`file-${path}`).h(28).flex_none().pl(8 + depth * 18).pr(8).gap(7).items_center().rounded(7).cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => entry.dir ? this.toggle(path, cx) : this.show(path, cx))
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.openMenu(path, entry.dir, cx); })
        .when(this.action?.path === path && this.action.kind !== "rename", el => el.bg(t.hover))
        .child(entry.dir ? svg(`mods/files-edit/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
        .child(svg(`mods/files-edit/${entry.dir ? "folder" : "file"}.svg`).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().min_w(0).truncate().child(entry.name))
        .when(Boolean(mark), el => el.child(div().text_size(11).text_color(mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : t.blocked).child(mark))));
      const a = this.action;
      if (a?.path === path && a.kind === "rename") out[out.length - 1] = this.strip(depth, t);
      else if (a?.path === path && (a.kind === "menu" || a.kind === "delete")) out.push(this.strip(depth, t));
      else if (a?.path === path && (a.kind === "file" || a.kind === "folder")) out.push(this.strip(depth + 1, t));
      if (entry.dir && open) this.rows(path, depth + 1, out, t);
    }
    return out;
  }

  render(cx) {
    if (key() !== this.context?.key) this.refresh(cx);
    else this.refreshIfDue(cx);
    const t = theme();
    const font = this.code ? settings() : null;
    const bare = props()?.bare === true;
    return v_flex().id("files").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .child(h_flex().h(bare ? 32 : 42).flex_none().px(14).gap(8).items_center()
        .when(bare, el => el.text_size(12.5))
        .when(!bare, el => el.border_b(1).border_color(t.border))
        .when(Boolean(this.file), el => el.child(div().id("files-back").w(20).cursor_pointer().text_color(t.muted).on_click((_e, cx) => this.back(cx)).child("←")))
        .child((bare ? div().font_medium() : div().font_semibold()).child("Files"))
        .child(div().flex_1().min_w(0).truncate().text_right().text_size(bare ? 12.5 : 12).text_color(t.dim).child(this.file ? (this.dirty ? "● " : "") + this.file : this.root?.split(/[\\/]/).pop() ?? ""))
        .when(this.dirty, el => el.child(div().id("files-save").px(8).py(2).rounded(6).flex_none().cursor_pointer().text_size(12)
          .bg(t.hover).hover(s => s.text_color(t.foreground)).text_color(t.muted)
          .on_click((_e, cx) => this.save(cx)).child(this.saving ? "Saving…" : "Save"))))
      .when(Boolean(this.file && this.notice), el => el.child(div().px(14).py(4).flex_none().text_size(11.5).text_color(this.notice?.startsWith("Not saved") ? t.ansi1 : t.dim).child(this.notice ?? "")))
      .when(!this.file, el => el.child(v_flex().id("files-tree").flex_1().min_h(0).overflow_y_scrollbar().p(6)
        .on_mouse_down("right", (_e, cx) => this.openMenu("", true, cx))
        .when(this.action?.path === "" && Boolean(this.root), el => el.child(this.strip(0, t)))
        .children(this.rows("", 0, [], t))
        .when(Boolean(this.error) || !this.entries.get("")?.length, el => el.child(div().p(8).text_size(12).text_color(t.dim).child(this.error || (this.loading ? "Loading files…" : this.root ? "No files" : "No folder"))))
        .when(this.limited, el => el.child(div().p(8).text_size(11).text_color(t.dim).child("File list limited to 500 entries per folder and 5,000 total")))))
      .when(Boolean(this.file), el => el.child(this.code
        ? div().id("files-editor").flex_1().min_h(0).flex().flex_col()
          .on_key_down((e, cx) => { if (e.keystroke === "cmd-s") { cx.stop_propagation(); this.save(cx); } })
          .child(Editor.new(this.code).font_family(font.font_family).text_size(font.font_size).flex_1().min_h(0))
        : div().p(12).text_color(t.dim).child(this.fileError || "Loading file…")));
  }
}
