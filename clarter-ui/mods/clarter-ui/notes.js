// The Notes panel: one Markdown notepad kept in <app home>/notes.md, saved as you type.
// "- [ ] " lines are to-dos; ⌘↩ ticks or unticks the one under the cursor. The To-dos tab is todos.js.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState } from "gpui-base";
import { appHome, readTextFile, writeTextFile, checking, theme, window } from "herdr";
import { C, AUTO, ICON } from "./tokens.js";
import { togglePanel, panelShown } from "./workspace.js";
import { TodoList } from "./todos.js";

const SAVE_AFTER = 700;
const TODO = /^(\s*[-*+] \[)([ xX])(\] )/;
const notesPath = () => `${appHome()}/notes.md`;

// The line holding offset `at`: [start, end) in `text`.
function lineAt(text, at) {
    const start = text.lastIndexOf("\n", at - 1) + 1;
    const nl = text.indexOf("\n", at);
    return [start, nl === -1 ? text.length : nl];
}

export class Notes {
    init(cx) {
        this.original = null;
        this.notice = null;
        this.edits = 0;
        this.saving = false;
        this.tab = "notes";
        if (checking()) return;
        this.todos = new TodoList();
        this.todos.load(cx);
        const t = theme();
        this.code = EditorState.new({ language: "markdown", value: "", font_family: "Inter", font_size: 13,
            line_numbers: false, folding: false, soft_wrap: true,
            syntax: { keyword: t.ansi4, heading: t.ansi4, strong: t.foreground, list: t.ansi4, code: t.ansi2, quote: t.dim, link: t.ansi4, string: t.ansi2, comment: t.dim } });
        this.code.on("change", (_e, cx) => this.changed(cx));
        this.code.on("blur", (_e, cx) => this.save(cx));
        this.load(cx);
        // Picks up edits made elsewhere (an agent, another editor) while nothing here is unsaved.
        cx.timer.every(3000, (cx) => {
            if (!panelShown("notes") || window()?.visible === false) return;
            if (this.tab === "todos") this.todos.load(cx);
            else if (!this.dirty()) this.load(cx);
        });
    }

    dirty() { return this.original !== null && this.code.value() !== this.original; }

    load(cx) {
        cx.spawn(async (cx) => {
            const text = (await readTextFile(notesPath()).catch(() => null)) ?? "";
            if (this.dirty() || text === this.original) return;
            this.original = text;
            this.code.set_value(text);
            this.exists = true;
            cx.notify();
        });
    }

    changed(cx) {
        if (!this.dirty()) return;
        const n = ++this.edits;
        if (this.notice) { this.notice = null; cx.notify(); }
        cx.timer.after(SAVE_AFTER, (cx) => { if (n === this.edits) this.save(cx); });
    }

    save(cx) {
        if (!this.dirty() || this.saving) return;
        const text = this.code.value(), expected = this.original;
        this.saving = true;
        cx.spawn(async (cx) => {
            try {
                await writeTextFile(notesPath(), text, expected === "" && !this.exists ? null : expected);
                this.original = text; this.exists = true; this.notice = "Saved";
            } catch (e) {
                this.notice = /stale|match/.test(String(e)) ? "Not saved · notes.md changed on disk" : `Not saved · ${e}`;
            } finally {
                this.saving = false;
                if (this.dirty()) this.changed(cx);
                cx.notify();
            }
        });
    }

    // Ticks or unticks the to-do on the cursor's line; on any other line, makes it a to-do.
    toggleTodo(cx) {
        const text = this.code.value(), at = this.code.selected_range().start;
        const [start, end] = lineAt(text, at);
        const line = text.slice(start, end), m = line.match(TODO);
        const next = m ? `${m[1]}${m[2] === " " ? "x" : " "}${m[3]}${line.slice(m[0].length)}` : `- [ ] ${line.replace(/^\s*[-*+] /, "")}`;
        this.code.set_value(text.slice(0, start) + next + text.slice(end));
        const cursor = Math.max(start, at + next.length - line.length);
        this.code.set_selected_range({ start: cursor, end: cursor });
        this.changed(cx);
    }

    // A new to-do on its own line under the cursor's.
    addTodo(cx) {
        const text = this.code.value(), [, end] = lineAt(text, this.code.selected_range().start);
        const blank = text.slice(lineAt(text, end)[0], end).trim() === "";
        const insert = blank ? "- [ ] " : "\n- [ ] ";
        this.code.set_value(text.slice(0, end) + insert + text.slice(end));
        const cursor = end + insert.length;
        this.code.set_selected_range({ start: cursor, end: cursor });
        this.code.focus();
        this.changed(cx);
    }

    button(id, icon, tip, right, onClick) {
        return div().id(id).absolute().right(right).top(4).size(20).rounded(5).cursor_pointer().hover((s) => s.bg(C.bgRowSelected))
            .tooltip(tip).on_click(onClick)
            .child(svg(ICON(icon)).size(13).absolute().left(3.5).top(3.5).text_color(C.textSecondary));
    }

    tabLabel(id, label) {
        const on = this.tab === id;
        return div().id(`notes-tab-${id}`).px(6).py(3).rounded(5).cursor_pointer().text_size(12).line_height(AUTO(12)).font_weight(500)
            .text_color(on ? C.textPrimary : C.textTertiary).when(on, (el) => el.bg(C.bgRowSelected))
            .hover((s) => s.text_color(C.textPrimary))
            .on_click((_e, cx) => { this.tab = id; if (id === "todos") this.todos?.load(cx); cx.notify(); })
            .child(label);
    }

    render() {
        const todos = this.tab === "todos";
        const notice = todos ? this.todos?.notice : this.notice;
        const failed = notice?.startsWith("Not saved");
        return v_flex().id("notes-root").size_full().bg(C.bgSidebar)
            .child(div().w_full().h(29).flex_none().relative().border_b(1).border_color(C.borderSubtle)
                .child(h_flex().absolute().left(10).top(4).gap(2).child(this.tabLabel("notes", "Notes")).child(this.tabLabel("todos", "To-dos")))
                .when(Boolean(notice), (el) => el.child(div().absolute().right(64).top(8).text_size(11).line_height(AUTO(11))
                    .text_color(failed ? C.statusAttention : C.textMuted).child(failed ? "Not saved" : notice).tooltip(notice ?? "")))
                .when(todos && Boolean(this.todos), (el) => el.child(this.button("todos-copy", "menu-copy", "Copy the open to-dos", 37, (_e, cx) => this.todos.copy(cx))))
                .when(!todos, (el) => el.child(this.button("notes-todo", "checklist", "New to-do (⌘↩ ticks one)", 37, (_e, cx) => this.addTodo(cx))))
                .child(this.button("notes-close", "note", "Hide Notes", 13, () => togglePanel("notes"))))
            .child(todos && this.todos ? this.todos.render() : this.code
                ? div().id("notes-editor").flex_1().min_h(0).flex().flex_col().pl(8).pt(6)
                    .on_key_down((e, cx) => {
                        if (e.keystroke === "cmd-enter") { cx.stop_propagation(); this.toggleTodo(cx); }
                        else if (e.keystroke === "cmd-s") { cx.stop_propagation(); this.save(cx); }
                    })
                    .child(Editor.new(this.code).flex_1().min_h(0))
                : div().p(12).text_size(12).text_color(C.textMuted).child("Loading…"));
    }
}
