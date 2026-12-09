// The terminal right-click menu of the Clarter UI layout: Herdr's own pane items (copied from
// the shipped `menu` mod, since a terminal_menu replaces the whole menu) with the reply actions
// on top for Claude Code panes. Items act on props().target, never on the focused terminal.
import { terminals, panes } from "herdr";
import { isClaude } from "./actions.js";

export function menuItems(target, hasSelection) {
    const all = terminals();
    const term = all.find((t) => t.address === target.terminal);
    const parent = term?.parent && all.find((t) => t.address === term.parent);
    const toProgram = term?.labels?.["herdr.right-click"] === "program";
    const inTab = panes().some((pane) => pane.pane === target.pane);
    const claude = term && isClaude(term.address);
    return [
        ...(claude && hasSelection
            ? [
                  ["Ask in side chat", "act", "ask", "ask"],
                  ["Quote", "act", "quote", "quote"],
                  ["Dictate a reply", "act", "dictate", "mic"],
              ]
            : []),
        ...(claude
            ? [
                  ["Copy reply", "act", "copy", "copy", true],
                  ["Fork from here", "act", "fork", "fork"],
                  ["Pin as chapter", "act", "pin", "pin"],
                  ["Read aloud", "act", "read", "volume"],
                  ["Chapters", "act", "chapters", "bookmark"],
              ]
            : []),
        ...(inTab
            ? [
                  ["Rename", "pane.rename", { pane: target.pane }, "square-pen", claude],
                  ["Split right", "pane.split", { direction: "right", pane: target.pane }, "panel-right"],
                  ["Split down", "pane.split", { direction: "down", pane: target.pane }, "panel-bottom"],
                  ["Zoom", "pane.zoom", { pane: target.pane }, "square"],
              ]
            : []),
        ...(term
            ? [
                  toProgram
                      ? ["Use Herdr right-click menu", "terminal.right_click", { terminal: term.address, to: "menu" }, "terminal", !inTab && claude]
                      : ["Send right-clicks to pane", "terminal.right_click", { terminal: term.address, to: "program" }, "terminal", !inTab && claude],
              ]
            : []),
        ...(parent ? [[`Send back to ${parent.name || parent.address}`, "terminal.park", { terminal: term.address }, "terminal"]] : []),
        ...(inTab ? [["Close pane", "pane.close", { pane: target.pane }, "x", true]] : []),
    ].map(([label, command, args, icon, rule]) => ({ label, command, args, icon, rule: !!rule }));
}

export function iconPath(icon) {
    const own = ["ask", "quote", "mic", "copy", "fork", "pin", "volume", "bookmark", "stop", "x"];
    return own.includes(icon) ? `mods/clarter-ui-pane/icons/${icon}.svg` : `mods/workspace-chrome/${icon}.svg`;
}
