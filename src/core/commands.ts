import type { ActionIndex, ActionView } from "./move.js";
import type { Vertex } from "./board.js";

export type Command =
  | { kind: "analyze" | "ai"; visits?: number }
  | { kind: "play"; targets: string[] }
  | { kind: "go"; node: number }
  | { kind: "s" | "pass" | "finish" | "cancel" | "resign" | "draw" | "back" | "next" | "live" | "rewind" | "help" | "moves" | "board" | "quit" }
  | { kind: "save" | "load" | "model"; path: string };

export function parseCommand(text: string): Command {
  const tokens = text.trim().match(/"[^"]*"|'[^']*'|[^\s]+/g)?.map(word => word.replace(/^(['"])(.*)\1$/, "$2")) ?? [];
  const [verb, ...args] = tokens;
  if (!verb) throw new Error("Type a command. Enter help for examples.");
  switch (verb.toLowerCase()) {
    case "analyze":
    case "ai": {
      if (args.length > 1 || (args.length && !/^[1-9]\d*$/.test(args[0]))) {
        throw new Error("Supply a positive whole number of visits or leave it blank.");
      }
      return { kind: verb.toLowerCase() as "analyze" | "ai", visits: args.length ? Number(args[0]) : undefined };
    }
    case "play":
      if (!args.length) throw new Error("Specify one or more selections after play.");
      return { kind: "play", targets: args };
    case "goto":
      if (args.length !== 1 || !/^\d+$/.test(args[0])) throw new Error("Use goto followed by a history node ID.");
      return { kind: "go", node: Number(args[0]) };
    case "model":
    case "save":
    case "load":
      if (args.length !== 1) throw new Error(`Use ${verb} followed by a file path.`);
      return { kind: verb.toLowerCase() as "save" | "load" | "model", path: args[0] };
    default: {
      const kind = verb.toLowerCase();
      if (["s", "pass", "finish", "cancel", "resign", "draw", "back", "next", "live", "rewind", "help", "moves", "board", "quit"].includes(kind)) {
        if (args.length) throw new Error(`The ${verb} command takes no arguments.`);
        return { kind } as Command;
      }
      throw new Error(`Unknown command “${verb}”. Enter help for examples.`);
    }
  }
}

export function selectByLabel(
  vertices: readonly Vertex[], actions: ActionView, target: string,
): ActionIndex {
  const name = target.toLowerCase();
  const available = actions.vertices.find(id => vertices[id].label.toLowerCase() === name);
  if (available !== undefined) return available;
  const option = actions.options.find(option => option.id === name || option.label.toLowerCase() === name);
  if (option) return option.action;
  throw new Error(`“${target}” is unavailable at this step.`);
}
