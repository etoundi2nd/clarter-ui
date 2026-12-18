// The To-dos tab of the Notes panel: a checklist kept in <app home>/todos.md, one "- [ ] " line per item.
// Pasting several lines adds one item per line. A ticked item moves under "Completed", which starts collapsed; unticking puts it back at the end of the list.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, Textarea, TextareaState } from "gpui-base";
import { appHome, readTextFile, writeTextFile } from "herdr";
import { C, AUTO, ICON } from "./tokens.js";

const ITEM = /^\s*[-*+] \[([ xX])\] ?(.*)$/;
const todosPath = () => `${appHome()}/todos.md`;
const parse = (text) => text.split("\n").map((l) => l.match(ITEM)).filter(Boolean).map((m) => ({ done: m[1] !== " ", text: m[2] }));
// A pasted line without its list marker: "- [ ] ", "- ", "* ", "• ", "1. ".
const MARKER = /^\s*(?:[-*+•] (?:\[([ xX])\] )?|\d+[.)] )?/;
const serialize = (items) => items.map((i) => `- [${i.done ? "x" : " "}] ${i.text}`).join("\n") + (items.length ? "\n" : "");

export class TodoList {
    constructor() {
        this.items = [];
        this.disk = null;
        this.exists = false;
        this.showDone = false;
        this.notice = null;
        this.saving = false;
        // A textarea, not an input, so a pasted list keeps its line breaks.
        this.input = TextareaState.new({ placeholder: "Add a to-do, or paste a list", rows: 1 });
        this.input.set_auto_grow(1, 6);
        this.typed = "";
        this.input.on("change", (_e, cx) => this.changed(cx));
        this.input.on("submit", (_e, cx) => this.add(this.input.value(), cx));
    }

    dirty() { return this.disk !== null && serialize(this.items) !== serialize(parse(this.disk)); }

    load(cx) {
        cx.spawn(async (cx) => {
            const text = await readTextFile(todosPath()).catch(() => null);
            if (this.dirty() || this.saving || (text ?? "") === this.disk) return;
            this.disk = text ?? "";
            this.exists = text !== null;
            this.items = parse(this.disk);
            cx.notify();
        });
    }

    save(cx) {
        if (this.saving) { this.again = true; return; }
        const text = serialize(this.items), expected = this.exists ? this.disk : null;
        this.saving = true;
        cx.spawn(async (cx) => {
            try {
                await writeTextFile(todosPath(), text, expected);
                this.disk = text; this.exists = true; this.notice = null;
            } catch (e) {
                this.notice = /stale|match/.test(String(e)) ? "Not saved · todos.md changed on disk" : `Not saved · ${e}`;
            } finally {
                this.saving = false;
                if (this.again) { this.again = false; this.save(cx); }
                cx.notify();
            }
        });
    }

    // Enter (a typed line break) adds what is above it; a paste with line breaks adds every line.
    changed(cx) {
        const value = this.input.value(), before = this.typed;
        this.typed = value;
        if (!value.includes("\n")) return;
        const pasted = value.length - before.length > 1;
        const lines = value.split("\n");
        const rest = pasted ? "" : lines.pop();
        this.add(lines.join("\n"), cx, rest);
    }

    add(text, cx, rest = "") {
        const items = text.split("\n").map((line) => {
            const m = line.match(MARKER);
            return { done: Boolean(m[1]) && m[1] !== " ", text: line.slice(m[0].length).trim() };
        }).filter((i) => i.text);
        this.typed = rest;
        this.input.set_value(rest);
        if (!items.length) return;
        const firstDone = this.items.findIndex((i) => i.done);
        const open = items.filter((i) => !i.done), done = items.filter((i) => i.done);
        this.items.splice(firstDone === -1 ? this.items.length : firstDone, 0, ...open);
        this.items.push(...done);
        this.save(cx);
        cx.notify();
    }

    // The open items as a Markdown checklist on the clipboard.
    copy(cx) {
        const open = this.items.filter((i) => !i.done);
        cx.write_to_clipboard(serialize(open));
        this.notice = `Copied ${open.length}`;
        cx.notify();
    }

    toggle(item, cx) {
        this.items = this.items.filter((i) => i !== item);
        item.done = !item.done;
        const firstDone = this.items.findIndex((i) => i.done);
        if (item.done) this.items.push(item);
        else this.items.splice(firstDone === -1 ? this.items.length : firstDone, 0, item);
        this.save(cx);
        cx.notify();
    }

    remove(item, cx) {
        this.items = this.items.filter((i) => i !== item);
        this.save(cx);
        cx.notify();
    }

    clearDone(cx) {
        this.items = this.items.filter((i) => !i.done);
        this.save(cx);
        cx.notify();
    }

    row(item, i) {
        const box = div().id(`td-box-${i}`).flex_none().size(14).mt(3).rounded(3).border_1().cursor_pointer()
            .flex().items_center().justify_center()
            .border_color(item.done ? C.accent : C.textTertiary)
            .when(item.done, (el) => el.bg(C.accent).child(svg(ICON("check")).size(10).text_color(C.bgSidebar)))
            .hover((s) => s.border_color(C.accent))
            .tooltip(item.done ? "Untick" : "Tick")
            .on_click((_e, cx) => this.toggle(item, cx));
        return h_flex().id(`td-${i}`).w_full().items_start().gap(8).px(16).py(3).hover((s) => s.bg(C.bgRowHover))
            .child(box)
            .child(div().flex_1().min_w(0).text_size(13).line_height("20px")
                .text_color(item.done ? C.textTertiary : C.textPrimary).when(item.done, (el) => el.line_through())
                .child(item.text))
            .child(div().id(`td-del-${i}`).flex_none().size(16).mt(2).rounded(4).cursor_pointer().flex().items_center().justify_center()
                .hover((s) => s.bg(C.bgRowSelected)).tooltip("Delete")
                .on_click((_e, cx) => this.remove(item, cx))
                .child(svg(ICON("close-10")).size(8).text_color(C.textTertiary)));
    }

    render() {
        const open = this.items.filter((i) => !i.done), done = this.items.filter((i) => i.done);
        return v_flex().id("todos-root").flex_1().min_h(0)
            .child(div().w_full().flex_none().px(12).pt(10).pb(6)
                .child(Textarea.new(this.input).w_full().min_h(30).px(8).py(5).rounded(6).border_1().border_color(C.borderSubtle)
                    .bg(C.bgTerminal).text_size(13).text_color(C.textPrimary)))
            .child(v_flex().id("todos-list").flex_1().min_h(0).overflow_y_scroll().pb(12)
                .children(open.map((item, i) => this.row(item, i)))
                .when(open.length === 0, (el) => el.child(div().px(16).py(6).text_size(12).text_color(C.textMuted)
                    .child(done.length ? "All done" : "Nothing to do")))
                .when(done.length > 0, (el) => el
                    .child(h_flex().id("todos-done-toggle").w_full().items_center().gap(6).px(14).pt(12).pb(4).cursor_pointer()
                        .on_click((_e, cx) => { this.showDone = !this.showDone; cx.notify(); })
                        .child(svg(ICON(this.showDone ? "triangle-down" : "triangle-right")).size(10).text_color(C.textTertiary))
                        .child(div().flex_1().text_size(12).line_height(AUTO(12)).font_weight(500).text_color(C.textSecondary)
                            .child(`Completed (${done.length})`))
                        .when(this.showDone, (el) => el.child(div().id("todos-clear").text_size(11).text_color(C.textMuted).cursor_pointer()
                            .hover((s) => s.text_color(C.textPrimary)).on_click((_e, cx) => { cx.stop_propagation(); this.clearDone(cx); })
                            .child("Clear"))))
                    .when(this.showDone, (el) => el.children(done.map((item, i) => this.row(item, open.length + i))))));
    }
}
