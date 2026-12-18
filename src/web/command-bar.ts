import { parseCommand } from "../core/commands.js";
import { element } from "./dom.js";
import type { Playroom } from "./playroom.js";

const commands = ["play ", "pass", "finish", "cancel", "moves", "board", "back", "next", "goto ", "live", "resign", "draw", "s", "analyze", "ai", "em", "temp ", "help"];

function complete(playroom: Playroom, value: string): string {
  const match = /^(\s*(?:play|move)\s+)([^"']*)$/i.exec(value);
  let start = "", partial = value;
  let choices = playroom.match?.online ? [...commands, "rewind"] : commands;
  if (match) {
    const parts = match[2].split(/\s+/);
    partial = parts.pop()!;
    start = value.slice(0, value.length - partial.length);
    choices = playroom.commandTargets(parts).filter(label => !/\s|["']/.test(label)).map(label => `${label} `);
  }
  const matching = choices.filter(choice => choice.toLowerCase().startsWith(partial.toLowerCase()));
  if (!matching.length) return value;
  let prefix = matching[0];
  for (const choice of matching.slice(1)) {
    while (!choice.toLowerCase().startsWith(prefix.toLowerCase())) prefix = prefix.slice(0, -1);
  }
  return prefix.length > partial.length ? start + prefix : value;
}

export function installCommandBar(playroom: Playroom) {
  const form = element<HTMLFormElement>("command-form");
  const input = element<HTMLInputElement>("command-input");
  const history: string[] = [];
  let cursor = 0;
  let draft = "";
  form.addEventListener("submit", event => {
    event.preventDefault();
    const line = input.value.trim();
    if (!line) return;
    if (history.at(-1) !== line) history.push(line);
    cursor = history.length;
    draft = "";
    input.value = "";
    playroom.feedback("");
    void playroom.run(async () => {
      const command = parseCommand(line);
      switch (command.kind) {
        case "algorithm": throw new Error("Use the AI tab to choose an algorithm.");
        case "model": throw new Error("Load browser networks in Games → Import AI resources. Choose an evaluator in the AI tab.");
        case "temp": playroom.temperature(command.temperature); break;
        case "ai": playroom.search(true, command.visits, command.count); break;
        case "analyze": playroom.search(false, command.visits); break;
        case "s": playroom.toggleSelfPlay(); break;
        case "play": await playroom.selectLabels(command.targets); break;
        case "pass": await playroom.pass(); break;
        case "finish": await playroom.finish(); break;
        case "cancel": playroom.cancel(); break;
        case "back": case "next": case "live": playroom.go(command.kind); break;
        case "go": playroom.go(command.node); break;
        case "rewind": await playroom.rewind(); break;
        case "resign": await playroom.resign(); break;
        case "draw": await playroom.draw(); break;
        case "help": element<HTMLDialogElement>("help-dialog").showModal(); break;
        case "moves": {
          const actions = playroom.actions();
          const vertices = playroom.match?.session.game.info.board.vertices;
          playroom.feedback([
            ...actions.vertices.map(id => vertices?.[id]?.label),
            ...actions.options.map(option => option.id),
            ...(actions.canFinish ? [actions.finishLabel] : []),
          ].join(" · ") || "No selections are available.");
          break;
        }
        case "board": playroom.feedback(`Viewing position ${playroom.node}.`); break;
        default: throw new Error("Use the Games menu to import or export a local game.");
      }
    });
  });
  input.addEventListener("keydown", event => {
    if (event.isComposing) return;
    if (event.key === "Tab" && !event.shiftKey && input.selectionStart === input.value.length && input.selectionEnd === input.value.length) {
      const next = complete(playroom, input.value);
      if (next !== input.value) { event.preventDefault(); input.value = next; }
    } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      if (cursor === history.length) draft = input.value;
      cursor = Math.max(0, Math.min(history.length, cursor + (event.key === "ArrowUp" ? -1 : 1)));
      input.value = history[cursor] ?? draft;
    }
  });
  window.addEventListener("keydown", event => {
    if (event.key !== "/" || event.isComposing || event.ctrlKey || event.metaKey || event.defaultPrevented
        || !input.getClientRects().length || input.closest("[inert]")
        || document.querySelector("dialog[open]") || (event.target as HTMLElement | null)?.closest("input,textarea,select,[contenteditable]")) return;
    event.preventDefault();
    input.focus();
  });
}
