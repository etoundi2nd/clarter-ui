// The AI menu of a pull request row (an overlay copy of this mod, props.role "pr-actions"), and the
// Toolbar's side of "Open in Claude": start the agent, wait until it takes input, paste the draft.
import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { props, closeOverlay, exec, run, shared, setShared, terminals, agents } from "herdr";
import { C, ICON } from "./tokens.js";
import { PR_ACTIONS, PR_REQUEST, startAi } from "./github.js";

const pause = (s) => exec("sleep", [String(s)]);
const sh = (script, ...args) => exec("sh", ["-c", script, "sh", ...args]);
const AGENT_READY_TRIES = 60;

export class PrActions {
    render() {
        const { pr, folder, overlay } = props() ?? {};
        // startAi only runs a command or sets a shared value: nothing awaits after the popup closes.
        const choose = (a) => { startAi(a, pr, folder); closeOverlay(overlay); };
        return v_flex().id("pr-actions").w_full().min_h(0).p(5).bg("#1f2225").text_size(12.8)
            .children(PR_ACTIONS.map((a) => h_flex().id(`pa-${a.id}`).h(31).px(8).gap(9).rounded(7).items_center().cursor_pointer()
                .text_color("#e3e4e6")
                .hover((s) => s.bg("#2d3034"))
                .on_click(() => choose(a))
                .child(svg(ICON(a.icon)).size(14).flex_none().text_color("#adb0b4"))
                .child(div().flex_1().child(a.label))));
    }
}

export function watchPrRequests(cx) {
    cx.timer.every(150, (cx) => {
        const r = shared(PR_REQUEST);
        if (!r) return;
        setShared(PR_REQUEST, null);
        cx.spawn(async () => openWithDraft(r));
    });
}

// Pasted, not sent: hc send and tab.new's task both press Enter.
async function openWithDraft({ tab, text }) {
    const before = new Set(terminals().map((t) => t.address));
    run("tab.new", tab);
    let terminal = null;
    for (let i = 0; i < AGENT_READY_TRIES; i++) {
        await pause(0.5);
        terminal ??= terminals().find((t) => !before.has(t.address))?.address;
        if (terminal && agents().find((a) => a.address === terminal)?.status === "idle") break;
    }
    if (!terminal) return;
    await pause(0.5);
    const clip = await exec("pbpaste");
    await sh('printf %s "$1" | pbcopy', text);
    run("pane.focus", { terminal });
    run("terminal.paste");
    await pause(0.3);
    if (clip?.code === 0) await sh('printf %s "$1" | pbcopy', clip.stdout);
}
