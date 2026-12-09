// Claude Desktop's text and reply actions for Claude Code panes in the Clarter UI layout, opened
// as overlays of this mod. props().role picks the part: "selection" (the bar over selected text),
// "ask" (its side chat field), "chapters", "reply" (one reply to read); props().tab means the
// layout's terminal_menu.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextView } from "gpui-base";
import { props, run, closeOverlay, openOverlay, terminals, setShared } from "herdr";
import * as act from "./actions.js";
import { menuItems, iconPath } from "./menu.js";

const C = { bg: "#1f2225", border: "#363a3f", hover: "#2d3034", text: "#e3e4e6", muted: "#adb0b4", dim: "#7c7f82", accent: "#82b7ed", quote: "#2a2e33" };

const close = () => closeOverlay(props()?.overlay);

// An overlay's tasks are cancelled 250 ms after it closes, so the actions it starts run in the
// pane header of their terminal, which takes this request (main.js).
export const REQUEST = "clarter-ui-pane.request";
const handOff = (name, terminal, pick = {}) => setShared(REQUEST, { id: `${Date.now()}-${Math.random()}`, name, terminal, pick });

// Runs a reply action for the right-click menu, the selection bar and the pane header's keys.
export async function perform(name, terminal, pick = {}) {
    switch (name) {
        case "ask": return openAsk(terminal, pick.text, pick.at);
        case "quote": return act.quote(terminal, pick.text);
        case "dictate": return act.dictate(terminal, pick.text);
        case "copy": return act.copyReply(terminal, pick);
        case "fork": return act.fork(terminal, pick);
        case "pin": return act.pin(terminal, pick);
        case "read": return act.readAloud(terminal, pick);
        case "copy-text": return act.setClipboard(pick.text);
        case "send-ask": return act.askSide(terminal, pick.text, pick.question);
        case "jump": return act.jump(terminal, pick.chapter) || openReply(terminal, pick.chapter.uuid);
        case "chapters": return openChapters(terminal);
    }
}

export function openSelectionBar(terminal, text, row, at) {
    return openOverlay({ mod: "clarter-ui-pane", kind: "popup", frame: "none", width: 234, height: 42, at: at ?? "pointer", props: { role: "selection", terminal, text, row, at } });
}

function openAsk(terminal, text, at) {
    if (!text) return;
    openOverlay({ mod: "clarter-ui-pane", kind: "popup", frame: "none", width: 420, height: 96, at: at ?? "pointer", props: { role: "ask", terminal, text } });
}

export async function openChapters(terminal) {
    const transcript = await act.transcriptOf(terminal);
    if (!transcript) return;
    openOverlay({ mod: "clarter-ui-pane", kind: "popup", width: 340, height: 300, props: { role: "chapters", terminal, transcript } });
}

async function openReply(terminal, uuid) {
    const r = await act.replyFor(terminal, { uuid });
    if (r) openOverlay({ mod: "clarter-ui-pane", kind: "dialog", width: 680, height: 0.75, props: { role: "reply", terminal, reply: r.reply } });
}

export class ClarterActions extends View {
    init(_props, cx) {
        this.at = 0;
        this.handle = cx.focus_handle();
        const p = props() ?? {};
        if (p.role === "ask") {
            this.input = InputState.new({ placeholder: "Ask about this…" });
            this.input.on("submit", () => { handOff("send-ask", p.terminal, { text: p.text, question: this.input.value() }); close(); });
            this.input.focus();
        } else {
            this.handle.focus();
        }
        if (!p.role) {
            const sel = terminals().find((t) => t.address === p.target?.terminal)?.selection;
            this.hasSelection = !!sel && (sel.start.row !== sel.end.row || sel.start.col !== sel.end.col);
        }
    }

    close() { this.input?.release(); }

    render(cx) {
        switch (props()?.role) {
            case "selection": return this.selectionBar();
            case "ask": return this.askField();
            case "chapters": return this.chapterList(cx);
            case "reply": return this.replyView();
            default: return this.menu(cx);
        }
    }

    // The bar Claude Desktop shows over selected text: Ask in side chat · Quote · dictate.
    selectionBar() {
        const p = props();
        const label = (id, text, fn) => div().id(id).h(30).px(10).rounded(7).flex().items_center().text_size(13).text_color(C.text)
            .hover((s) => s.bg(C.hover)).on_click((_e, cx) => { cx.stop_propagation(); fn(); }).child(text);
        const rule = () => div().w(1).h(18).bg(C.border);
        return h_flex().id("sel-bar").track_focus(this.handle).h(40).px(5).gap(3).items_center().rounded(10).border(1).border_color(C.border).bg(C.bg)
            .on_key_down((e, cx) => {
                if (e.keystroke === "escape") close();
                // The bar holds the keyboard: Cmd+C still copies the selection the person made.
                else if (e.keystroke === "cmd-c") { handOff("copy-text", p.terminal, { text: p.text }); close(); }
                else return;
                cx.stop_propagation();
            })
            .child(label("sel-ask", "Ask in side chat", () => { close(); openAsk(p.terminal, p.text, p.at); }))
            .child(rule())
            .child(label("sel-quote", "Quote", () => { handOff("quote", p.terminal, { text: p.text }); close(); }))
            .child(rule())
            .child(div().id("sel-mic").size(30).rounded(7).flex().items_center().justify_center().text_color(C.muted).tooltip("Dictate a reply")
                .hover((s) => s.bg(C.hover).text_color(C.text))
                .on_click((_e, cx) => { cx.stop_propagation(); handOff("dictate", p.terminal, { text: p.text }); close(); })
                .child(svg(iconPath("mic")).size(16)));
    }

    askField() {
        const p = props();
        return v_flex().id("ask").gap(6).p(8).rounded(10).border(1).border_color(C.border).bg(C.bg)
            .on_key_down((e, cx) => { if (e.keystroke === "escape") { close(); cx.stop_propagation(); } })
            .child(div().px(8).py(4).rounded(6).bg(C.quote).text_size(12).text_color(C.dim).truncate().child(`“${act.firstLine(p.text, 120)}”`))
            .child(Input.new(this.input).h(30).px(8).rounded(6).border(1).border_color(C.border).text_size(13).text_color(C.text));
    }

    chapterList(cx) {
        const p = props();
        const list = act.chapters(p.transcript);
        return v_flex().id("chapters").track_focus(this.handle).w_full().p(5).bg(C.bg).text_size(12.8)
            .on_key_down((e, cx) => { if (e.keystroke === "escape") { close(); cx.stop_propagation(); } })
            .child(div().px(8).pt(4).pb(6).text_size(11).font_weight(500).text_color(C.dim).child("CHAPTERS"))
            .when(!list.length, (el) => el.child(div().px(8).py(6).text_color(C.dim).child("No chapters yet. Pin a reply with Pin as chapter.")))
            .child(v_flex().id("chapters-scroll").max_h(240).overflow_y_scrollbar().children(list.map((c, i) =>
                h_flex().id(`ch-${i}`).h(31).px(8).gap(9).rounded(7).items_center().text_color(C.text).hover((s) => s.bg(C.hover))
                    .on_click((_e, cx) => { handOff("jump", p.terminal, { chapter: c }); close(); })
                    .child(svg(iconPath("bookmark")).size(14).flex_none().text_color(C.muted))
                    .child(div().flex_1().min_w(0).truncate().child(c.title))
                    .child(div().id(`ch-x-${i}`).p(3).rounded(4).text_color(C.dim).tooltip("Unpin")
                        .hover((s) => s.text_color(C.text).bg(C.border))
                        .on_click((_e, cx) => { cx.stop_propagation(); act.unpin(p.transcript, c.uuid); cx.notify(); })
                        .child(svg(iconPath("x")).size(12))))));
    }

    replyView() {
        const p = props();
        const button = (id, icon, tip, fn) => div().id(id).p(5).rounded(6).text_color(C.muted).tooltip(tip)
            .hover((s) => s.bg(C.hover).text_color(C.text)).on_click((_e, cx) => { cx.stop_propagation(); fn(); })
            .child(svg(iconPath(icon)).size(15));
        const pick = { uuid: p.reply.uuid };
        return v_flex().id("reply").track_focus(this.handle).size_full().bg(C.bg)
            .on_key_down((e, cx) => { if (e.keystroke === "escape") { close(); cx.stop_propagation(); } })
            .child(h_flex().px(14).py(10).gap(4).items_center().border_b(1).border_color(C.border)
                .child(div().flex_1().min_w(0).truncate().text_size(13).font_weight(500).text_color(C.text).child(act.firstLine(p.reply.prompt, 90)))
                .child(button("r-copy", "copy", "Copy", () => act.copyReply(p.terminal, pick)))
                .child(button("r-fork", "fork", "Fork from here", () => { handOff("fork", p.terminal, pick); close(); }))
                .child(button("r-read", "volume", "Read aloud", () => act.readAloud(p.terminal, pick)))
                .child(button("r-close", "x", "Close", close)))
            .child(v_flex().id("reply-scroll").flex_1().min_h(0).overflow_y_scrollbar().px(16).py(12)
                .child(TextView.markdown("reply-text", p.reply.text).selectable(true).text_size(13)));
    }

    menu(cx) {
        const p = props() ?? {};
        const list = menuItems(p.target ?? {}, this.hasSelection);
        const choose = (it) => {
            if (it.command !== "act") run(it.command, it.args);
            else if (p.target?.terminal) handOff(it.args, p.target.terminal, { selection: this.hasSelection });
            close();
        };
        return v_flex().id("menu").track_focus(this.handle).w_full().min_h(0).p(5).bg(C.bg).text_size(12.8)
            .on_key_down((e, cx) => {
                if (e.key === "down") this.at = (this.at + 1) % list.length;
                else if (e.key === "up") this.at = (this.at + list.length - 1) % list.length;
                else if (e.key === "enter") choose(list[this.at]);
                else if (e.key === "escape") close();
                else return;
                cx.notify();
            })
            .children(list.map((it, i) => v_flex()
                .when(i > 0 && it.rule, (el) => el.child(div().mx(7).my(4).h(1).bg(C.border)))
                .child(h_flex().id(`mi-${i}`).h(31).px(8).gap(9).rounded(7).items_center().text_color(C.text)
                    .when(i === this.at, (el) => el.bg(C.hover))
                    .hover((s) => s.bg(C.hover))
                    .on_click((_e, cx) => choose(it))
                    .child(svg(iconPath(it.icon)).size(14).flex_none().text_color(C.muted))
                    .child(div().flex_1().child(it.label)))));
    }
}
