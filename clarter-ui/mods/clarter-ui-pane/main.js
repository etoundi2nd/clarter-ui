// Pane header of the Clarter UI layout: program icon, name, folder; split, zoom and close
// appear while the pointer is on the header. Props from the app: { pane, terminal }.
// On Claude Code panes it also carries the reply actions (actions.js, actions-ui.js) and opens the
// selection bar when a selection is released in its terminal.
import { div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { panes, props, run, home, terminals, focused, nextCommand, shared, setShared, notify } from "herdr";
import * as act from "./actions.js";
import { perform, openSelectionBar, ClarterActions, REQUEST } from "./actions-ui.js";

const C = { bg: "#22262b", divider: "#363a3f", title: "#e3e4e6", folder: "#7c7f82", icon: "#adb0b4", hover: "#2d3034", accent: "#82b7ed" };
const NEEDS_SELECTION = ["ask", "quote", "dictate", "bar"];

function folder(cwd) {
    if (!cwd) return "";
    const h = home();
    return cwd === h ? "~" : cwd.startsWith(h + "/") ? "~" + cwd.slice(h.length) : cwd;
}

const spanned = (sel) => !!sel && (sel.start.row !== sel.end.row || sel.start.col !== sel.end.col);

// Overlay copies (props.role, or props.tab for the terminal menu) are ClarterActions views.
const overlay = () => !!(props()?.role || props()?.tab);

export default class FramePane extends ClarterActions {
    init(p, cx) {
        if (overlay()) return super.init(p, cx);
        this.hovered = false;
        this.transcript = null;
        this.lastSel = null;
        cx.spawn(async (cx) => { for (;;) { const c = await nextCommand(); this.command(c); cx.notify(); } });
        cx.timer.every(100, () => {
            const r = shared(REQUEST);
            if (!r || r.terminal !== props()?.terminal) return;
            setShared(REQUEST, null);
            this.handle(r.name, r.terminal, r.pick);
        });
        // The transcript names the chapters; a new session in this pane changes it.
        const load = async (cx) => {
            const t = props()?.terminal;
            const next = t && act.isClaude(t) ? await act.transcriptOf(t) : null;
            if (next !== this.transcript) { this.transcript = next; cx.notify(); }
        };
        cx.spawn(load);
        cx.timer.every(15000, (cx) => { cx.spawn(load); });
        // Read aloud plays in the background; its pid file says when it ended.
        cx.timer.every(1500, (cx) => {
            if (shared("clarter-ui-pane.speaking") !== props()?.terminal) return;
            cx.spawn(async () => { if (!(await act.speaking())) setShared("clarter-ui-pane.speaking", null); });
        });
    }

    mine() {
        const t = props()?.terminal;
        return t && focused()?.terminal === t && act.isClaude(t) ? t : null;
    }

    command(name) {
        const terminal = this.mine();
        if (terminal) this.withSelection(name, terminal);
    }

    // Requests from overlays: the menu leaves reading the selection to this copy.
    handle(name, terminal, pick = {}) {
        if (!pick.selection) return perform(name, terminal, pick);
        this.withSelection(name, terminal);
    }

    async withSelection(name, terminal) {
        const sel = terminals().find((t) => t.address === terminal)?.selection;
        if (NEEDS_SELECTION.includes(name) && !spanned(sel))
            return notify({ title: "Select some text first", level: "warning", timeout: 2 });
        const text = spanned(sel) ? await act.selectedText(terminal) : null;
        if (name === "bar") return text && openSelectionBar(terminal, text, Math.min(sel.start.row, sel.end.row));
        perform(name, terminal, { text, row: spanned(sel) ? Math.min(sel.start.row, sel.end.row) : null });
    }

    onRelease(e, cx) {
        const terminal = this.mine();
        if (!terminal) return;
        cx.spawn(async (cx) => {
            await cx.sleep(40);
            const sel = terminals().find((t) => t.address === terminal)?.selection;
            if (!spanned(sel)) return;
            const key = JSON.stringify(sel);
            // Clicks on the bar itself release the mouse over the same selection.
            if (key === this.lastSel) return;
            this.lastSel = key;
            const text = await act.selectedText(terminal);
            if (text.length < 2) return;
            openSelectionBar(terminal, text, Math.min(sel.start.row, sel.end.row), { x: Math.max(8, e.position.x - 40), y: e.position.y + 14 });
        });
    }

    button(id, icon, command, args, tip) {
        return div().id(id).p(3).rounded(4).text_color(C.folder).tooltip(tip)
            .hover((s) => s.bg(C.hover).text_color(C.title))
            .on_click((_e, cx) => { cx.stop_propagation(); run(command, args); })
            .child(svg(`mods/pane/${icon}.svg`).size(13));
    }

    replyButton(id, icon, name, tip, terminal, active) {
        return div().id(id).p(3).rounded(4).text_color(active ? C.accent : C.folder).tooltip(tip)
            .hover((s) => s.bg(C.hover).text_color(C.title))
            .on_click((_e, cx) => {
                cx.stop_propagation();
                const sel = terminals().find((t) => t.address === terminal)?.selection;
                cx.spawn(async () => {
                    const text = spanned(sel) ? await act.selectedText(terminal) : null;
                    perform(name, terminal, { text, row: spanned(sel) ? Math.min(sel.start.row, sel.end.row) : null });
                });
            })
            .child(svg(`mods/clarter-ui-pane/icons/${icon}.svg`).size(13));
    }

    render(cx) {
        if (overlay()) return super.render(cx);
        const p = panes().find((x) => x.pane === props()?.pane);
        if (!p) return div();
        const terminal = props()?.terminal ?? p.terminal;
        const claude = terminal && act.isClaude(terminal);
        if (claude && !spanned(terminals().find((t) => t.address === terminal)?.selection)) this.lastSel = null;
        const chapters = claude && this.transcript ? act.chapters(this.transcript).length : 0;
        const speaking = claude && shared("clarter-ui-pane.speaking") === terminal;
        const prog = p.program;
        const name = p.name || (prog?.agent ? prog.name : !prog || prog.shell ? "Terminal" : p.title || prog.name);
        const icon = prog?.agent && prog.icon
            ? (prog.tint ? svg(prog.icon).size(13).text_color(C.icon) : image(prog.icon).size(13))
            : image("mods/clarter-ui-pane/terminal.svg").size(13);
        const pane = p.pane;
        return h_flex().id(`pane-head-${pane}`).size_full().pl(11).pr(8).items_center().bg(C.bg).border_b(1).border_color(C.divider)
            .on_hover((hovered, cx) => { this.hovered = hovered; cx.notify(); })
            .on_click(() => run("pane.focus", { pane }))
            .on_window_mouse_up("left", (e, cx) => this.onRelease(e, cx))
            .child(div().size(13).flex_none().child(icon))
            .child(div().ml(8).flex_none().text_size(12).line_height("15px").font_weight(500).text_color(C.title).child(name))
            .child(div().ml(6).flex_1().min_w(0).truncate().text_size(12).line_height("15px").text_color(C.folder).child(folder(p.cwd)))
            .when(p.status === "working", (el) => el.child(svg("mods/clarter-ui/icons/spinner.svg").size(12).flex_none().text_color(C.icon).spin(900)))
            .when(chapters > 0, (el) => el.child(h_flex().id(`chapters-${pane}`).flex_none().ml(6).px(4).py(2).gap(3).rounded(4).items_center()
                .text_size(11).text_color(C.folder).tooltip("Chapters")
                .hover((s) => s.bg(C.hover).text_color(C.title))
                .on_click((_e, cx) => { cx.stop_propagation(); perform("chapters", terminal); })
                .child(svg("mods/clarter-ui-pane/icons/bookmark.svg").size(12))
                .child(String(chapters))))
            .when(speaking && !this.hovered, (el) => el.child(h_flex().flex_none().ml(6)
                .child(this.replyButton(`read-${pane}`, "stop", "read", "Stop reading", terminal, true))))
            .when(this.hovered && claude, (el) => el.child(h_flex().flex_none().gap(2).ml(6).pr(4).mr(2).border_r(1).border_color(C.divider)
                .child(this.replyButton(`copy-${pane}`, "copy", "copy", "Copy reply", terminal))
                .child(this.replyButton(`fork-${pane}`, "fork", "fork", "Fork from here", terminal))
                .child(this.replyButton(`pin-${pane}`, "pin", "pin", "Pin as chapter", terminal))
                .child(this.replyButton(`read-${pane}`, speaking ? "stop" : "volume", "read", speaking ? "Stop reading" : "Read aloud", terminal, speaking))))
            .when(this.hovered, (el) => el.child(h_flex().flex_none().gap(2).ml(6)
                .child(this.button(`split-r-${pane}`, "split-right", "pane.split", { pane, direction: "right" }, "Split right"))
                .child(this.button(`split-d-${pane}`, "split-down", "pane.split", { pane, direction: "down" }, "Split down"))
                .child(this.button(`zoom-${pane}`, p.zoomed ? "unzoom" : "zoom", "pane.zoom", { pane }, p.zoomed ? "Unzoom" : "Zoom"))
                .child(this.button(`close-${pane}`, "close", "pane.close", { pane }, "Close pane"))));
    }
}
