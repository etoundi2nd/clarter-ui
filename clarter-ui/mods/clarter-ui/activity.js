// The right panel: pull requests that involve you in the shown space's repo, its servers
// (bin/dev and friends), its scheduled runs (herdr-task), and the plan limits and context of the session in focus.
import { div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { spaces, agents, terminals, focused, run, exec, home, appHome, readTextFile, shared, checking, window, settings } from "herdr";
import { C, ICON, AUTO, stop, age } from "./tokens.js";
import { prRow } from "./github.js";
import { togglePanel } from "./workspace.js";
import { projectOf, loadProjects, resolveServers, serverArgv, serverFolder, isServer } from "./servers.js";
import { loadSchedules, scheduleRow, scheduleKey, startSchedule, switchSchedule } from "./schedules.js";

// `herdr-task list` costs about half a second of CPU, so the schedules are read again only every
// 5 minutes, when the shown space changes, after Start or the switch, and when a run starts or ends.
const SCHEDULES_EVERY = 300000;
const liveRuns = () => terminals().filter((k) => k.state === "live" && k.labels?.["herdr-task"]).map((k) => k.address).sort().join(" ");

const python = (args) => exec("python3", args).catch(() => null);
const json = (r) => { try { return r?.code === 0 ? JSON.parse(r.stdout || "null") : null; } catch { return null; } };
const CODEX = `f=$(ls -t "$HOME"/.codex/sessions/*/*/*/*.jsonl 2>/dev/null | head -n 1); [ -n "$f" ] || exit 0
grep -o '"rate_limits":{.*' "$f" | tail -n 1 | sed 's/^"rate_limits"://' | jq -c '{plan: .plan_type, primary, secondary}' 2>/dev/null`;

function plan(account) {
    if (account?.planDisplayName) return account.planDisplayName.replace(/^claude\s+/i, "");
    if (/max/.test(account?.userRateLimitTier ?? "")) return "Max";
    const org = (account?.organizationType ?? "").replace(/^claude_/, "");
    return org ? org[0].toUpperCase() + org.slice(1) : null;
}

const PR_FILTERS = [
    { id: "involved", label: "Involved", tip: "Open pull requests that involve you" },
    { id: "mine", label: "Mine", tip: "Open pull requests you created" },
    { id: "review", label: "To review", tip: "Open pull requests awaiting review (not drafts)" },
    { id: "all", label: "All", tip: "All open pull requests" },
];

const left = (s) => s < 3600 ? `${Math.max(1, Math.floor(s / 60))}m` : s < 86400 ? `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m` : `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`;

export class Activity {
    init(cx) {
        this.involved = null;
        this.prFilter = localStorage.getItem("clarter-ui.prFilter") ?? "involved";
        if (!PR_FILTERS.some((f) => f.id === this.prFilter)) this.prFilter = "involved";
        this.servers = [];
        this.projectsText = undefined;
        this.projects = {};
        this.schedules = [];
        this.schedulesAt = 0;
        this.runs = liveRuns();
        this.starting = new Set();
        this.inactiveOpen = localStorage.getItem("clarter-ui.inactiveSchedulesOpen") === "1";
        this.usage = [];
        try { this.seen = JSON.parse(localStorage.getItem("clarter-ui.seenReviews") ?? "{}"); } catch { this.seen = {}; }
        if (checking()) return;
        cx.timer.every(30000, (cx) => this.load(cx));
        cx.timer.every(600000, (cx) => this.refreshUsage(cx));
        cx.timer.every(1000, (cx) => this.watchRuns(cx));
        this.refreshUsage(cx);
        cx.timer.every(1000, (cx) => { if (spaces().find((s) => s.active)?.id !== this.loadedFor) this.load(cx); else this.watchProjects(cx); });
        this.load(cx);
    }

    load(cx) {
        if (this.busy || window()?.visible === false) return;
        const space = spaces().find((s) => s.active);
        this.busy = true;
        this.loadedFor = space?.id;
        cx.spawn(async (cx) => {
            try {
                if (space?.folder && !space.machine) {
                    await this.loadPrs(space.folder);
                    this.project = await projectOf(space.folder);
                    this.root = this.project.root;
                    ({ text: this.projectsText, all: this.projects } = await loadProjects());
                    this.servers = await resolveServers(this.project, this.projects);
                    if (this.schedulesFor !== space.id || Date.now() - this.schedulesAt >= SCHEDULES_EVERY) {
                        this.schedules = await loadSchedules([space.folder, this.root]);
                        this.schedulesFor = space.id; this.schedulesAt = Date.now();
                    }
                } else { this.involved = null; this.project = null; this.servers = []; this.schedules = []; this.schedulesFor = null; }
                cx.notify();
            } finally { this.busy = false; }
        });
    }

    async loadPrs(folder) {
        const filter = this.prFilter;
        const found = json(await python(["-I", `${appHome()}/mods/clarter-ui/github.py`, "involved", folder, filter]));
        if (filter !== this.prFilter) return;
        this.involved = found;
        // A PR seen for the first time is the baseline: only reviews after it count as new.
        for (const pr of this.involved?.prs ?? []) if (!(pr.url in this.seen)) this.seen[pr.url] = pr.lastReviewAt ?? "";
        localStorage.setItem("clarter-ui.seenReviews", JSON.stringify(this.seen));
    }

    setPrFilter(id, cx) {
        if (id === this.prFilter) return;
        this.prFilter = id;
        localStorage.setItem("clarter-ui.prFilter", id);
        this.involved = this.involved && { ...this.involved, prs: [], loading: true };
        cx.notify();
        const space = spaces().find((s) => s.active);
        if (space?.folder && !space.machine) cx.spawn(async (cx) => { await this.loadPrs(space.folder); cx.notify(); });
    }

    // One 20px line: the filter chips, then the repo name.
    prFilters() {
        return h_flex().w_full().h(20).flex_none().pl(6).pr(8).gap(2).items_start()
            .children(PR_FILTERS.map((f) => {
                const on = f.id === this.prFilter;
                return div().id(`pr-filter-${f.id}`).flex_none().h(16).px(5).rounded(4).cursor_pointer()
                    .when(on, (el) => el.bg(C.bgRowSelected))
                    .hover((s) => s.bg(C.bgRowSelected))
                    .tooltip(f.tip)
                    .on_mouse_down("left", stop)
                    .on_click((_e, cx) => { cx.stop_propagation(); this.setPrFilter(f.id, cx); })
                    .child(div().text_size(10).line_height("16px").text_color(on ? C.textPrimary : C.textMuted).child(f.label));
            }))
            .child(div().flex_1().min_w(0))
            .child(div().flex_shrink(1).min_w(0).truncate().text_size(10).line_height("16px").text_color(C.textMuted).child(this.involved.repo));
    }

    // Layout settings writes projects.json: show its change within a second.
    watchProjects(cx) {
        if (this.watching || !this.project) return;
        this.watching = true;
        cx.spawn(async (cx) => {
            try {
                const { text, all } = await loadProjects();
                if (text !== this.projectsText) {
                    this.projectsText = text; this.projects = all;
                    this.servers = await resolveServers(this.project, all);
                    cx.notify();
                }
            } finally { this.watching = false; }
        });
    }

    refreshUsage(cx) {
        cx.spawn(async (cx) => { this.usage = await this.loadUsage(); cx.notify(); });
    }

    // One row per Claude account with a session open (its status line saved the limits).
    async loadUsage() {
        const out = [];
        const found = json(await python(["-I", `${appHome()}/mods/clarter-ui/accounts.py`])) ?? { accounts: [] };
        const now = Date.now() / 1000;
        const limit = (label, used, resets) => (resets && resets <= now ? { label, used: 0, left: null } : { label, used: Math.max(0, Math.min(100, used ?? 0)), left: resets ? resets - now : null });
        const many = found.accounts.length > 1;
        for (const acc of found.accounts.filter((x) => x.open && x.limits)) {
            const l = acc.limits;
            out.push({
                key: acc.dir, icon: "icons/claude.svg", plan: plan(acc.oauth), at: acc.at,
                name: many && acc.displayName ? `Claude · ${acc.displayName}` : acc.org ? `Claude ${acc.org}` : "Claude",
                limits: [
                    l.five_hour && limit("5-hour", l.five_hour.used_percentage, l.five_hour.resets_at),
                    l.seven_day && limit("Weekly", l.seven_day.used_percentage, l.seven_day.resets_at),
                    l.seven_day_opus && limit("Weekly · Opus", l.seven_day_opus.used_percentage, l.seven_day_opus.resets_at),
                ].filter(Boolean),
            });
        }
        const codex = json(await exec("sh", ["-c", CODEX]).catch(() => null));
        if (codex) out.push({
            key: "codex", name: "Codex", icon: "icons/codex.svg", plan: codex.plan ? codex.plan[0].toUpperCase() + codex.plan.slice(1) : null, at: null,
            limits: [codex.primary, codex.secondary].filter(Boolean).map((w) => limit(w.window_minutes === 300 ? "5-hour" : w.window_minutes === 10080 ? "Weekly" : `${w.window_minutes}m`, w.used_percent, w.resets_at)),
        });
        return out;
    }

    heading(label, count, divider) {
        return div().w_full().h(30).flex_none().relative()
            .when(divider, (el) => el.child(div().absolute().left(8).right(8).top(0).h(1).bg(C.borderSection)))
            .child(div().absolute().left(8).top(8).text_size(12).line_height("14px").font_weight(500).text_color(C.textMuted).child(label))
            .when(count != null, (el) => el.child(div().absolute().right(9).top(9).text_size(10).line_height("12px").text_color(C.textMuted).child(String(count))));
    }

    // The fold row of the switched-off schedules; open or closed is kept across restarts.
    inactiveHeading(count) {
        const open = this.inactiveOpen;
        return h_flex().id("schedules-inactive").w_full().h(26).flex_none().px(8).items_center().gap(4).rounded(4).cursor_pointer()
            .hover((s) => s.bg(C.bgRowSelected))
            .tooltip(open ? "Hide switched-off schedules" : "Show switched-off schedules")
            .on_mouse_down("left", stop)
            .on_click((_e, cx) => {
                cx.stop_propagation();
                this.inactiveOpen = !open;
                localStorage.setItem("clarter-ui.inactiveSchedulesOpen", this.inactiveOpen ? "1" : "0");
                cx.notify();
            })
            .child(svg(ICON(open ? "tree-chevron-down" : "tree-chevron-right")).size(12).flex_none().text_color(C.textTertiary))
            .child(div().flex_1().min_w(0).truncate().text_size(11).line_height("14px").text_color(C.textMuted).child("Inactive"))
            .child(div().flex_none().text_size(10).line_height("12px").text_color(C.textMuted).child(String(count)));
    }

    prRow(pr) {
        return prRow(pr, {
            hovered: this.hoverPr === pr.url,
            onHover: (on, cx) => { this.hoverPr = on ? pr.url : this.hoverPr === pr.url ? null : this.hoverPr; cx.notify(); },
            fresh: pr.lastReviewAt && pr.lastReviewAt > (this.seen[pr.url] ?? ""),
            onClick: (cx) => {
                this.seen[pr.url] = pr.lastReviewAt ?? new Date().toISOString();
                localStorage.setItem("clarter-ui.seenReviews", JSON.stringify(this.seen));
                exec("open", [pr.url]);
                cx.notify();
            },
            folder: this.root,
        });
    }

    serverRow(srv, space) {
        const id = `${srv.dir}:${srv.cmd}`;
        const running = terminals().find((k) => k.state === "live" && isServer(k.argv, srv)
            && (k.labels?.["herdr.space"] ?? null) === space?.id);
        const name = srv.cmd.replace(/^\.\//, "");
        return div().id(`server-${id}`).w_full().h(32).flex_none().relative()
            .child(h_flex().absolute().left(8).right(78).top(9).gap(6).min_w(0)
                .child(div().min_w(0).truncate().text_size(12).line_height("14px").text_color(C.textPrimary).child(name))
                .when(Boolean(srv.dir), (el) => el.child(div().flex_none().text_size(10).line_height("14px").text_color(C.textMuted).child(srv.dir))))
            .child(h_flex().id(`server-btn-${id}`).absolute().right(8).top(5).h(22).pl(5).pr(7).items_center().rounded(4).cursor_pointer()
                .bg(C.bgServerControl).border(1).border_color(C.borderServerControl)
                .hover((s) => s.border_color(C.textTertiary))
                .tooltip(running ? `Stop ${name}` : `Start ${name}${srv.dir ? ` in ${srv.dir}` : ""} in a new tab`)
                .on_mouse_down("left", stop)
                .on_click((_e, cx) => {
                    cx.stop_propagation();
                    if (running) run("terminal.kill", { terminal: running.address });
                    else run("tab.new", { space: space.id, folder: serverFolder(this.root, srv), name, argv: serverArgv(srv), focus: false });
                })
                .child(image(ICON(running ? "stop" : "play")).size(10).flex_none())
                .child(div().ml(4).text_size(11).line_height("14px").text_color(C.textMuted).child(running ? "Stop" : "Start")));
    }

    scheduleRow(row) {
        const key = scheduleKey(row);
        return scheduleRow(row, {
            starting: this.starting.has(key),
            onStart: (cx) => {
                this.starting.add(key);
                cx.notify();
                // run-now returns once the agent is ready (up to two minutes); the live terminal shows it running after.
                cx.spawn(async (cx) => { await startSchedule(row); this.starting.delete(key); this.reloadSchedules(cx); });
            },
            onToggle: (cx) => {
                row.on = !row.on;
                cx.notify();
                cx.spawn(async (cx) => { await switchSchedule(row, row.on); this.reloadSchedules(cx); });
            },
        });
    }

    reloadSchedules(cx) {
        const space = spaces().find((s) => s.active);
        this.schedulesAt = Date.now();
        cx.spawn(async (cx) => { this.schedules = await loadSchedules([space?.folder, this.root]); cx.notify(); });
    }

    // A scheduled run started or ended: its row's last run and next time changed.
    watchRuns(cx) {
        const runs = liveRuns();
        if (runs === this.runs) return;
        this.runs = runs;
        if (this.schedules.length) this.reloadSchedules(cx);
    }

    bar(used) {
        const fill = used >= 90 ? C.statusError : used >= 70 ? C.statusWarning : C.statusSuccess;
        const pct = Math.max(0, Math.min(100, used));
        return div().flex_basis(84).flex_grow(1).flex_shrink(1).min_w(24).h(13).relative()
            .child(div().absolute().left(0).right(0).top(4).h(5).rounded(2.5).bg(C.bgProgressTrack))
            .child(div().absolute().left(0).top(4).w(`${pct}%`).h(5).rounded(2.5).bg(fill));
    }

    provider(u) {
        const ago = u.at ? Math.max(0, Math.round((Date.now() / 1000 - u.at) / 60)) : null;
        return v_flex().w_full().pb(8).flex_none()
            .child(div().w_full().h(26).relative()
                .child(image(u.icon).size(14).rounded(3).absolute().left(8).top(6))
                .child(h_flex().absolute().left(28).right(u.at ? 112 : 8).top(5).h(16).items_center()
                    .child(div().flex_shrink(1).min_w(0).truncate().text_size(12).line_height("14px").font_weight(500).text_color(C.textPrimary).child(u.name))
                    .when(Boolean(u.plan), (el) => el.child(div().ml(6).flex_none().h(16).px(4).rounded(4).bg(C.bgPlanBadge).text_size(10).line_height("16px").text_color(C.textPlan).child(u.plan))))
                .when(ago != null, (el) => el.child(div().absolute().right(8).top(6).text_size(10).line_height("13px").text_color(C.textMuted)
                    .child(ago < 1 ? "updated just now" : `updated ${ago < 60 ? `${ago}m` : `${Math.round(ago / 60)}h`} ago`))))
            .children(u.limits.map((l) => {
                const warn = l.used >= 70;
                return h_flex().w_full().h(24).pt(5).pb(6).px(8).items_start()
                    .child(div().flex_basis(84).flex_shrink(50).min_w(Math.ceil(l.label.length * 5.6) + 8).truncate().text_size(11).line_height("13px").text_color(C.textMuted).child(l.label))
                    .child(this.bar(l.used))
                    .child(h_flex().w(38).flex_none().justify_end().text_size(11).line_height("13px").text_color(warn ? C.statusWarning : C.textPrimary).child(`${Math.round(l.used)}%`))
                    .child(h_flex().w(50).flex_none().justify_end().text_size(10).line_height("13px").text_color(C.textMuted).child(l.left != null ? left(l.left) : ""));
            }));
    }

    session() {
        const address = focused()?.terminal;
        const a = agents().find((x) => x.address === address);
        const info = a ? (shared("clarter-ui.info") ?? {})[a.address] : null;
        if (!a || info?.context == null) return null;
        const where = [a.space_name, a.program?.name].filter(Boolean).join(" · ");
        return v_flex().w_full().flex_none()
            .child(div().w_full().h(24).relative()
                .child(div().absolute().left(8).top(5).text_size(12).line_height("14px").font_weight(500).text_color(C.textPrimary).child("This session"))
                .child(h_flex().absolute().left(100).right(8).top(6).h(13).justify_end().child(div().min_w(0).truncate().text_size(10).line_height("13px").text_color(C.textMuted).child(where))))
            .child(h_flex().w_full().h(20).px(8).pt(2).items_start()
                .child(this.bar(info.context))
                .child(div().ml(8).flex_none().text_size(11).line_height("13px").text_color(C.textPrimary).child(`ctx ${Math.round(info.context)}%`)))
            .child(div().w_full().h(24).relative()
                .child(div().absolute().left(8).right(8).top(3).truncate().text_size(10).line_height("13px").text_color(C.textMuted)
                    .child([info.model, info.effort && `${info.effort} effort`, info.cacheUntil && info.cacheUntil > Date.now() / 1000 ? `cache warm for ${left(info.cacheUntil - Date.now() / 1000)}` : info.cacheUntil ? "cache expired" : null].filter(Boolean).join(" · "))));
    }

    render() {
        const space = spaces().find((s) => s.active);
        const prs = this.involved?.prs ?? [];
        const sections = [];
        if (this.involved?.repo) sections.push(v_flex().w_full().flex_none()
            .child(this.heading("Pull requests", this.involved.loading ? null : prs.length, false))
            .child(this.prFilters())
            .when(!prs.length, (el) => el.child(div().w_full().h(28).px(8).pt(6).text_size(11).text_color(C.textMuted)
                .child(this.involved.loading ? "Loading…" : "No pull requests match this filter.")))
            // Heading and scope line take 50px of the section's half of the panel; the rows scroll in the rest.
            .child(v_flex().id("pr-list").w_full().flex_none().overflow_y_scrollbar()
                // A scroll area needs a definite height to scroll; max_h alone only clips. Rows are 40px.
                .h(this.height > 0 ? Math.min(prs.length * 40, Math.max(40, this.height / 2 - 50)) : prs.length * 40)
                .children(prs.map((pr) => this.prRow(pr)))));
        const servers = this.servers;
        if (servers.length) sections.push(v_flex().w_full().flex_none()
            .child(this.heading("Servers", servers.length, sections.length > 0))
            .children(servers.map((srv) => this.serverRow(srv, space))));
        if (this.schedules.length) {
            // Switched-off schedules sit in their own group under the active ones, closed unless opened.
            const active = this.schedules.filter((row) => row.on), inactive = this.schedules.filter((row) => !row.on);
            sections.push(v_flex().w_full().flex_none()
                .child(this.heading("Schedules", active.length, sections.length > 0))
                .children(active.map((row) => this.scheduleRow(row)))
                .when(inactive.length > 0, (el) => el.child(this.inactiveHeading(inactive.length)))
                .when(inactive.length > 0 && this.inactiveOpen, (el) => el.children(inactive.map((row) => this.scheduleRow(row)))));
        }
        const session = this.session();
        if (this.usage.length || session) sections.push(v_flex().w_full().flex_none()
            .child(this.heading("Usage", null, sections.length > 0))
            .children(this.usage.map((u) => this.provider(u)))
            .when(Boolean(session), (el) => el.child(session)));
        return v_flex().id("activity-root").size_full().bg(C.bgSidebar)
            .on_size_change((size, cx) => { this.height = size.height / (settings().zoom ?? 1); cx.notify(); })
            .child(div().w_full().h(29).flex_none().relative().border_b(1).border_color(C.borderSubtle)
                .child(div().absolute().left(16).top(7).text_size(12).line_height(AUTO(12)).font_weight(500).text_color(C.textSecondary).child("Activity"))
                .child(div().id("activity-close").absolute().right(13).top(4).size(20).rounded(5).cursor_pointer().hover((s) => s.bg(C.bgRowSelected))
                    .tooltip("Hide Activity (⌘⌥B)")
                    .on_click(() => togglePanel("activity"))
                    .child(image(ICON("layers")).size(14).absolute().left(3).top(3))))
            .child(v_flex().id("activity-body").flex_1().min_h(0).overflow_y_scrollbar().pl(7).pr(9).pt(8).pb(12).gap(12)
                .when(!sections.length, (el) => el.child(div().p(8).text_size(11).text_color(C.textMuted).child(space?.machine ? "Activity shows this computer's spaces only." : "Nothing to show for this space yet.")))
                .children(sections));
    }
}
