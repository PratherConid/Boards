import { finishLabel, type ActionIndex, type ActionView } from "./move.js";
import type { Vertex } from "./board.js";

export type Command =
  | { kind: "analyze"; visits?: number }
  | { kind: "ai"; visits?: number; count: number }
  | { kind: "temp"; temperature: number }
  | { kind: "play"; targets: string[] }
  | { kind: "go"; node: number }
  | { kind: "s" | "pass" | "finish" | "cancel" | "resign" | "draw" | "back" | "next" | "live" | "rewind" | "help" | "moves" | "board" | "quit" }
  | { kind: "save" | "load" | "model" | "algorithm"; path: string };

function positive(input: string, name: string) {
  if (!/^[1-9]\d*$/.test(input) || !Number.isSafeInteger(Number(input))) {
    throw new Error(`Supply a positive whole number of ${name}.`);
  }
  return Number(input);
}

export function parseCommand(text: string): Command {
  const tokens = text.trim().match(/"[^"]*"|'[^']*'|[^\s]+/g)?.map(word => word.replace(/^(['"])(.*)\1$/, "$2")) ?? [];
  const [verb, ...args] = tokens;
  if (!verb) throw new Error("Type a command. Enter help for examples.");
  switch (verb.toLowerCase()) {
    case "analyze":
      if (args.length > 1) throw new Error("Use analyze [visits].");
      return { kind: "analyze", visits: args.length ? positive(args[0], "visits") : undefined };
    case "ai":
      if (args.length > 2) throw new Error("Use ai [visits] [moves].");
      return { kind: "ai", visits: args.length ? positive(args[0], "visits") : undefined,
        count: args.length > 1 ? positive(args[1], "moves") : 1 };
    case "em":
      if (args.length > 1) throw new Error("Use em [moves].");
      return { kind: "ai", count: args.length ? positive(args[0], "moves") : 1 };
    case "temp": {
      const temperature = Number(args[0]);
      if (args.length !== 1 || !args[0].trim() || !Number.isFinite(temperature) || temperature < 0) {
        throw new Error("Use temp followed by a finite nonnegative temperature.");
      }
      return { kind: "temp", temperature };
    }
    case "play":
      if (!args.length) throw new Error("Specify one or more selections after play.");
      return { kind: "play", targets: args };
    case "goto":
      if (args.length !== 1 || !/^\d+$/.test(args[0])) throw new Error("Use goto followed by a history node ID.");
      return { kind: "go", node: Number(args[0]) };
    case "algorithm":
      if (args.length !== 1) throw new Error("Use algorithm list or algorithm ID.");
      return { kind: "algorithm", path: args[0] };
    case "model":
      if (args.length !== 1) throw new Error("Use model list, model ID[=CHECKPOINT], model file.onnx or model default.");
      return { kind: "model", path: args[0] };
    case "save":
    case "load":
      if (args.length !== 1) throw new Error(`Use ${verb} followed by a file path.`);
      return { kind: verb.toLowerCase() as "save" | "load", path: args[0] };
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

export function selectionLabels(vertices: readonly Vertex[], actions: ActionView): string[] {
  return [...actions.vertices.map(id => vertices[id].label), ...actions.options.map(option => option.id)];
}

export function moveLabels(vertices: readonly Vertex[], actions: ActionView): string[] {
  const labels = selectionLabels(vertices, actions);
  const finish = finishLabel(actions);
  if (finish !== null) labels.push(finish);
  return labels;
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
