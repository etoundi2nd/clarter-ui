// What the selection bar, the reply buttons in the pane header and the right-click menu do.
// Every action names the terminal it acts on; none relies on the focused one except
// terminal.copy and terminal.paste, which have no terminal argument and get a pane.focus first.
import { exec, hc, run, home, readTextFile, notify, shared, setShared, terminals } from "herdr";

const DIR = () => `${home()}/.config/herdr-app/mods/clarter-ui-pane`;
const ALOUD_PY = () => `${home()}/Library/Application Support/pipx/venvs/aloud/bin/python`;
const SPEAK_PID = () => `${home()}/.cache/clarter-ui/speak.pid`;
export const CHAPTERS = "clarter-ui-pane.chapters";

const sh = (script, ...args) => exec("sh", ["-c", script, "sh", ...args]);
const py = (...args) => exec("python3", [`${DIR()}/replies.py`, ...args]);
const json = (r) => { try { return r?.code === 0 ? JSON.parse(r.stdout) : null; } catch { return null; } };
const pause = (s) => exec("sleep", [String(s)]);

export const isClaude = (terminal) => terminals().find((t) => t.address === terminal)?.program?.key === "claude";

export async function clipboard() {
    const r = await exec("pbpaste");
    return r?.code === 0 ? r.stdout : "";
}

export const setClipboard = (text) => sh('printf %s "$1" | pbcopy', text);

// terminal.copy only writes the clipboard, so the text the person had there is put back.
export async function selectedText(terminal) {
    const before = await clipboard();
    run("pane.focus", { terminal });
    run("terminal.copy");
    let text = await clipboard();
    for (let i = 0; i < 3 && text === before; i++) { await pause(0.05); text = await clipboard(); }
    if (text !== before) await setClipboard(before);
    return text.replace(/[ \t]+$/gm, "").trim();
}

// Pastes as a draft (bracketed paste, no Enter): hc send always submits.
async function pasteDraft(terminal, text) {
    const before = await clipboard();
    await setClipboard(text);
    run("pane.focus", { terminal });
    run("terminal.paste");
    await pause(0.3);
    await setClipboard(before);
}

const quoted = (text) => text.split("\n").map((l) => (l.trim() ? `> ${l}` : ">")).join("\n");

export async function quote(terminal, text) {
    if (!text) return;
    await pasteDraft(terminal, `${quoted(text)}\n\n`);
}

// /btw only counts as the side question when it starts the prompt as typed text: hc send wraps
// its text in a tag, and a multi-line paste collapses. So the draft is stashed (Claude Code puts
// it back after the send) and the question goes in as one pasted line.
export async function askSide(terminal, text, question) {
    const ask = question?.trim() || "Explain this.";
    const flat = text.replace(/\s+/g, " ").trim();
    await hc(["keys", terminal, "ctrl+s"]);
    await pasteDraft(terminal, `/btw ${ask} (about: "${flat.length > 600 ? `${flat.slice(0, 600)}…` : flat}")`);
    const r = await hc(["keys", terminal, "enter"]);
    if (r?.code !== 0) notify({ title: "Side chat failed", body: (r?.stderr || "").trim().slice(0, 200), level: "error" });
}

export async function dictate(terminal, text) {
    await quote(terminal, text);
    const voice = await voiceSettings();
    notify({
        title: "Dictate your reply",
        body: voice?.enabled ? (voice.mode === "hold" ? "Hold Space to talk." : "Press Space to talk.") : "Turn on Claude Code voice input with /voice, or use macOS Dictation.",
        level: "info",
        timeout: 4,
    });
}

async function voiceSettings() {
    const raw = await readTextFile(`${home()}/.claude/settings.json`).catch(() => null);
    try { return JSON.parse(raw ?? "{}").voice ?? null; } catch { return null; }
}

// The cache clarter-ui's claude-info.py keeps per terminal; asked directly when it isn't there yet.
export async function transcriptOf(terminal) {
    const cached = await readTextFile(`${home()}/.cache/clarter-ui/agents/${terminal}.json`).catch(() => null);
    try { const t = JSON.parse(cached ?? "null")?.transcript; if (t) return t; } catch {}
    const all = json(await exec("python3", [`${home()}/.config/herdr-app/mods/clarter-ui/claude-info.py`]));
    return all?.[terminal]?.transcript ?? null;
}

export async function replies(terminal) {
    const t = await transcriptOf(terminal);
    return t ? { transcript: t, list: json(await py("list", t)) ?? [] } : { transcript: null, list: [] };
}

// pick: {uuid} a known reply, {text} the reply that holds that text; else the latest one.
export async function replyFor(terminal, pick = {}) {
    const { transcript, list } = await replies(terminal);
    if (!list.length) {
        notify({ title: "No reply found", body: "This pane has no Claude Code reply yet.", level: "warning", timeout: 3 });
        return null;
    }
    let index = list.length - 1;
    if (pick.uuid) index = Math.max(0, list.findIndex((r) => r.uuid === pick.uuid));
    else if (pick.text) {
        const found = json(await py("find", transcript, pick.text));
        if (typeof found === "number") index = found;
    }
    return { transcript, reply: list[index], count: list.length };
}

export async function copyReply(terminal, pick) {
    const r = await replyFor(terminal, pick);
    if (!r) return;
    await setClipboard(r.reply.text);
    notify({ title: "Reply copied", body: firstLine(r.reply.text), level: "success", timeout: 2 });
}

export async function fork(terminal, pick) {
    const r = await replyFor(terminal, pick);
    if (!r) return;
    const res = json(await py("fork", r.transcript, String(r.reply.index)));
    if (!res?.session) return notify({ title: "Fork failed", level: "error" });
    const cmd = res.account ? `claude-as ${res.account} --resume ${res.session}` : `claude --resume ${res.session}`;
    run("tab.new", { name: `Fork · ${firstLine(r.reply.prompt, 24)}`, folder: res.cwd, argv: ["zsh", "-ic", cmd] });
}

// Reads the selected text when there is one, else the reply.
export async function readAloud(terminal, pick = {}) {
    if (await speaking()) return stopSpeaking();
    const text = pick.text || (await replyFor(terminal, pick))?.reply.text;
    if (!text) return;
    setShared("clarter-ui-pane.speaking", terminal);
    await sh('printf %s "$1" | "$2" "$3" >/dev/null 2>&1 &', text, ALOUD_PY(), `${DIR()}/speak.py`);
}

export async function speaking() {
    return !!(await readTextFile(SPEAK_PID()).catch(() => null));
}

export async function stopSpeaking() {
    await exec(ALOUD_PY(), [`${DIR()}/speak.py`, "stop"]);
    setShared("clarter-ui-pane.speaking", null);
}

// Chapters live per transcript, so a fork or a restarted terminal still finds them.
export function chapters(transcript) {
    return (shared(CHAPTERS) ?? {})[transcript] ?? [];
}

function saveChapters(transcript, list) {
    const all = { ...(shared(CHAPTERS) ?? {}) };
    if (list.length) all[transcript] = list; else delete all[transcript];
    setShared(CHAPTERS, all);
}

export async function pin(terminal, pick = {}) {
    const r = await replyFor(terminal, pick);
    if (!r) return;
    const list = chapters(r.transcript).filter((c) => c.uuid !== r.reply.uuid);
    const chapter = { uuid: r.reply.uuid, index: r.reply.index, title: firstLine(r.reply.prompt, 48), row: pick.row ?? null, at: Date.now() };
    saveChapters(r.transcript, [...list, chapter].sort((a, b) => a.index - b.index));
    notify({ title: "Pinned as chapter", body: chapter.title, level: "success", timeout: 2 });
    const title = await chapterTitle(r.reply);
    if (title) saveChapters(r.transcript, chapters(r.transcript).map((c) => (c.uuid === chapter.uuid ? { ...c, title } : c)));
}

export function unpin(transcript, uuid) {
    saveChapters(transcript, chapters(transcript).filter((c) => c.uuid !== uuid));
}

export function jump(terminal, chapter) {
    if (chapter.row == null) return false;
    run("terminal.scroll", { terminal, to: "top" });
    run("terminal.scroll", { terminal, lines: Math.max(0, chapter.row - 2) });
    run("terminal.select", { terminal, at: { row: chapter.row, col: 0 }, mode: "line" });
    return true;
}

async function chapterTitle(reply) {
    const ask = "Name this exchange in 2 to 5 words, in the language of the request. Answer with the title only.\n\n" +
        `Request:\n${reply.prompt.slice(0, 600)}\n\nAnswer:\n${reply.text.slice(0, 1500)}`;
    const r = await exec("zsh", ["-lic", 'claude -p --model haiku --no-session-persistence "$1"', "zsh", ask], { timeout: 45000 }).catch(() => null);
    const title = r?.code === 0 ? r.stdout.trim().split("\n").pop().replace(/^["'#*\s]+|["'*\s.]+$/g, "") : "";
    return title && title.length <= 60 ? title : null;
}

export function firstLine(text, max = 80) {
    const line = (text ?? "").split("\n").map((l) => l.replace(/^[>#*\-\s]+/, "").trim()).find(Boolean) ?? "";
    return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}
