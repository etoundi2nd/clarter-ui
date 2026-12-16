// The layout's settings dialog (props.role "settings", opened from the sidebar footer): the
// commands that start an AI tool, which one the pull request AI menu runs, the prompts it sends, and the
// servers of the shown space's project: auto-discovered at the repo's top and/or a list of folders,
// each with a command or searched for bin/dev and friends (servers.js, stored in projects.json).
import { div, image } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { props, closeOverlay, shared, setShared, spaces, pickFolder, home } from "herdr";
import { C, ICON, layoutSettings } from "./tokens.js";
import { projectOf, loadProjects, projectConfig, updateProject } from "./servers.js";

const save = (patch) => setShared("clarter-ui.settings", { ...layoutSettings(shared), ...patch });

export class Settings {
    init(cx) {
        this.add = InputState.new({ value: "", placeholder: "Add a command, e.g. claude-work" });
        this.add.on("submit", (_e, cx) => this.addCommand(cx));
        this.prompt = InputState.new({ value: layoutSettings(shared).reviewPrompt });
        this.prompt.on("change", () => save({ reviewPrompt: this.prompt.value() }));
        this.addressPrompt = InputState.new({ value: layoutSettings(shared).addressPrompt });
        this.addressPrompt.on("change", () => save({ addressPrompt: this.addressPrompt.value() }));
        this.openPrompt = InputState.new({ value: layoutSettings(shared).openPrompt });
        this.openPrompt.on("change", () => save({ openPrompt: this.openPrompt.value() }));
        this.handle = cx.focus_handle();
        this.srvCmd = InputState.new({ value: "", placeholder: "Command (optional), e.g. pnpm dev" });
        this.srvDir = InputState.new({ value: "", placeholder: "Folder, e.g. backend" });
        this.srvCmd.on("submit", (_e, cx) => this.addServer(cx));
        this.srvDir.on("submit", (_e, cx) => this.addServer(cx));
        const space = spaces().find((x) => x.active);
        this.project = null;
        this.projects = {};
        if (space?.folder && !space.machine) cx.spawn(async (cx) => {
            this.project = await projectOf(space.folder);
            this.projects = (await loadProjects()).all;
            cx.notify();
        });
    }

    config() { return projectConfig(this.projects, this.project.key); }

    // Shows the change at once, then writes it.
    change(cx, fn) {
        const key = this.project.key;
        this.projects = { ...this.projects, [key]: fn(this.config()) };
        cx.notify();
        cx.spawn(async (cx) => {
            try { this.projects = (await updateProject(key, fn)).all; }
            catch (e) { this.projects = (await loadProjects()).all; this.note = `Couldn't save projects.json: ${e?.message ?? e}`; }
            cx.notify();
        });
    }

    // A folder as typed or picked: inside the repo it is kept relative to it, outside absolute.
    relDir(dir) {
        const root = this.project.root.replace(/\/+$/, "");
        dir = dir.trim().replace(/^~(?=\/|$)/, home());
        if (dir.length > 1) dir = dir.replace(/\/+$/, "");
        if (dir === root || dir === ".") return "";
        if (dir.startsWith(`${root}/`)) return dir.slice(root.length + 1);
        return dir.replace(/^\.\//, "");
    }

    // A command with a folder (empty: the repo's top) is one server; a folder alone is searched.
    addServer(cx) {
        if (!this.project) return;
        const cmd = this.srvCmd.value().trim();
        const raw = this.srvDir.value().trim();
        const dir = this.relDir(raw);
        if (!cmd && !raw) { this.note = "Enter a folder, a command, or both."; cx.notify(); return; }
        if (this.config().servers.some((x) => x.cmd === cmd && x.dir === dir)) { this.note = "Already in the list."; cx.notify(); return; }
        // The first entry of a project that never set the switch turns auto discover off.
        const first = typeof this.projects[this.project.key]?.auto !== "boolean";
        this.change(cx, (c) => ({ auto: first ? false : c.auto, servers: c.servers.some((x) => x.cmd === cmd && x.dir === dir) ? c.servers : [...c.servers, { cmd, dir }] }));
        this.note = null;
        this.srvCmd.set_value("");
        this.srvDir.set_value("");
        cx.notify();
    }

    browse(cx) {
        if (!this.project) return;
        cx.spawn(async (cx) => {
            const dir = await pickFolder({ prompt: "Choose" });
            if (dir) { this.srvDir.set_value(this.relDir(dir)); cx.notify(); }
        });
    }

    serverRow(srv, i) {
        return h_flex().id(`srv-${i}`).w_full().h(30).px(8).items_center().rounded(6).hover((st) => st.bg(C.bgRowHover))
            .child(srv.cmd
                ? div().flex_1().min_w(0).truncate().font_family("Menlo").text_size(12).text_color(C.textPrimary).child(srv.cmd)
                : div().flex_1().min_w(0).truncate().text_size(12).text_color(C.textMuted).child("bin/dev, bin/server… found here"))
            .child(div().mx(8).flex_none().max_w(150).truncate().text_size(11).text_color(C.textMuted).child(srv.dir || "repo top"))
            .child(div().id(`srv-rm-${i}`).size(20).flex_none().rounded(4).relative().cursor_pointer().tooltip("Remove")
                .hover((st) => st.bg(C.bgRowSelected))
                .on_click((_e, cx) => { cx.stop_propagation(); this.change(cx, (c) => ({ ...c, servers: c.servers.filter((_x, j) => j !== i) })); })
                .child(image(ICON("close-10")).size(10).absolute().left(5).top(5)));
    }

    servers(label, hint, field) {
        const button = (id, text, onClick) => h_flex().id(id).h(30).px(12).flex_none().items_center().rounded(6).cursor_pointer()
            .bg(C.bgServerControl).border(1).border_color(C.borderServerControl).hover((st) => st.border_color(C.textTertiary))
            .on_click((_e, cx) => onClick(cx))
            .child(div().text_size(12).text_color(C.textPrimary).child(text));
        const out = v_flex().w_full().child(label(this.project ? `Servers · ${this.project.name}` : "Servers"));
        if (!this.project) return out.child(hint("Open a space on this computer to set its project's servers."));
        const c = this.config();
        const toggle = div().id("srv-auto").w(26).h(14).flex_none().relative().rounded(7).cursor_pointer()
            .bg(c.auto ? C.accent : C.bgSessionToggle)
            .child(div().size(10).absolute().top(2).left(c.auto ? 14 : 2).rounded(5).bg(c.auto ? C.textOnEmphasis : C.textSecondary));
        return out
            .child(hint("The Activity panel's start and stop buttons; each server runs in a new tab, in its folder. Auto discover and a folder added alone find bin/dev, bin/server, bin/servers and a package.json dev script; a folder with a command is that one server."))
            .child(h_flex().id("srv-auto-row").w_full().h(30).px(8).items_center().gap(10).rounded(6).cursor_pointer().hover((st) => st.bg(C.bgRowHover))
                .on_click((_e, cx) => this.change(cx, (x) => ({ ...x, auto: !x.auto })))
                .child(toggle)
                .child(v_flex().flex_1().min_w(0)
                    .child(div().text_size(12).text_color(C.textPrimary).child("Auto discover"))
                    .child(div().truncate().text_size(10).text_color(C.textMuted)
                        .child(c.auto ? "On: searches the repo's top and each folder in it" : "Off: only the folders below"))))
            .child(v_flex().w_full().mt(4).gap(2).children(c.servers.map((x, i) => this.serverRow(x, i))))
            .child(h_flex().w_full().mt(6).gap(8)
                .child(div().flex_1().min_w(0).child(field(this.srvCmd))))
            .child(h_flex().w_full().mt(6).gap(8)
                .child(div().flex_1().min_w(0).child(field(this.srvDir)))
                .child(button("srv-browse", "Browse", (cx) => this.browse(cx)))
                .child(button("srv-add", "Add", (cx) => this.addServer(cx))))
            .when(Boolean(this.note), (el) => el.child(div().pt(6).text_size(11).text_color(C.textMuted).child(this.note)));
    }

    addCommand(cx) {
        const cmd = this.add.value().trim();
        if (!cmd) return;
        const s = layoutSettings(shared);
        save({ aiCommands: s.aiCommands.includes(cmd) ? s.aiCommands : [...s.aiCommands, cmd], aiCommand: s.aiCommands.length ? s.aiCommand : cmd });
        this.add.set_value("");
        cx.notify();
    }

    commandRow(cmd, s) {
        const selected = cmd === s.aiCommand;
        return h_flex().id(`cmd-${cmd}`).w_full().h(30).px(8).items_center().rounded(6).cursor_pointer()
            .hover((st) => st.bg(C.bgRowHover))
            .on_click(() => save({ aiCommand: cmd }))
            .child(div().size(12).flex_none().rounded(6).border(1).border_color(selected ? C.accent : C.textTertiary).relative()
                .when(selected, (el) => el.child(div().size(6).rounded(3).bg(C.accent).absolute().left(2).top(2))))
            .child(div().ml(10).flex_1().min_w(0).truncate().font_family("Menlo").text_size(12).text_color(C.textPrimary).child(cmd))
            .when(selected, (el) => el.child(div().mr(8).flex_none().text_size(10).text_color(C.textMuted).child("AI review")))
            .child(div().id(`rm-${cmd}`).size(20).flex_none().rounded(4).relative().cursor_pointer().tooltip("Remove")
                .hover((st) => st.bg(C.bgRowSelected))
                .on_click((_e, cx) => { cx.stop_propagation(); const rest = s.aiCommands.filter((c) => c !== cmd); save({ aiCommands: rest, aiCommand: selected ? rest[0] ?? null : s.aiCommand }); })
                .child(image(ICON("close-10")).size(10).absolute().left(5).top(5)));
    }

    render() {
        const s = layoutSettings(shared);
        const label = (t) => div().pt(18).pb(4).text_size(12).font_weight(500).text_color(C.textPrimary).child(t);
        const hint = (t) => div().pb(8).text_size(11).line_height("15px").text_color(C.textMuted).child(t);
        const field = (state) => Input.new(state).h(30).px(8).rounded(6).border(1).border_color(C.borderPane).bg(C.bgTerminal).text_size(12).text_color(C.textPrimary);
        return v_flex().id("clarter-settings").track_focus(this.handle)
            .on_key_down((e, cx) => { if (e.key === "escape") { closeOverlay(props().overlay); cx.stop_propagation(); } })
            .size_full().p(18).bg(C.bgSidebar).text_color(C.textPrimary)
            .child(h_flex().items_center()
                .child(div().flex_1().text_size(15).font_weight(600).child("Layout settings"))
                .child(div().text_size(11).text_color(C.textTertiary).child("Esc")))
            .child(label("AI commands"))
            .child(hint("Commands that start an AI tool in a new terminal, such as shell aliases that sign in to a particular account. The selected one runs for the pull request AI menu."))
            .child(v_flex().w_full().gap(2).children(s.aiCommands.map((c) => this.commandRow(c, s))))
            .child(h_flex().w_full().mt(6).gap(8)
                .child(div().flex_1().min_w(0).child(field(this.add)))
                .child(h_flex().id("add-cmd").h(30).px(12).flex_none().items_center().rounded(6).cursor_pointer()
                    .bg(C.bgServerControl).border(1).border_color(C.borderServerControl).hover((st) => st.border_color(C.textTertiary))
                    .on_click((_e, cx) => this.addCommand(cx))
                    .child(div().text_size(12).text_color(C.textPrimary).child("Add"))))
            .child(label("Pull request prompts"))
            .child(hint("AI review and Address review send theirs; Open in Claude types its own without sending. {url}, {number} and {title} are the pull request's."))
            .child(v_flex().w_full().gap(6)
                .child(field(this.prompt))
                .child(field(this.addressPrompt))
                .child(field(this.openPrompt)))
            .child(this.servers(label, hint, field))
            .child(div().flex_1())
            .child(h_flex().pt(16).justify_end()
                .child(h_flex().id("done").h(30).px(14).items_center().rounded(6).cursor_pointer().bg(C.accent)
                    .hover((st) => st.opacity(0.88))
                    .on_click(() => closeOverlay(props().overlay))
                    .child(div().text_size(12).font_weight(500).text_color(C.bgApp).child("Done"))));
    }
}
