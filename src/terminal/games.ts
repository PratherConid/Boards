import type { GameConfig } from "../games/catalog.js";
import type { CheckersVariant } from "../games/checkers/rules.js";
import { amazonsTerminal } from "./games/amazons.js";
import { chessStarts, chessTerminal } from "./games/chess.js";
import { dotsTerminal } from "./games/dots.js";
import { startGo } from "./games/go.js";
import type { TerminalPresentation } from "./presentation.js";

type Start = (argument?: string) => GameConfig;

const starts = new Map<string, Start>([
  ...Object.entries(chessStarts),
  ["go", startGo],
  ["checkers", variant => ({ game: "checkers", ...(variant && { variant: variant as CheckersVariant }) })],
  ["othello", () => ({ game: "othello" })],
  ["gomoku", size => ({ game: "gomoku", ...(size && { size: Number(size) }) })],
  ["hex", size => ({ game: "hex", ...(size && { size: Number(size) }) })],
  ["dots", () => ({ game: "dots" })],
  ["amazons", () => ({ game: "amazons" })],
  ["quantum-go", size => ({ game: "quantum-go", ...(size && { size: Number(size) }) })],
]);

const presentations = new Map<string, TerminalPresentation>([
  ["chess", chessTerminal], ["dots", dotsTerminal], ["amazons", amazonsTerminal],
]);

export function terminalConfig(game: string, argument?: string): GameConfig {
  const start = starts.get(game);
  if (!start) throw new Error(`Choose ${Array.from(starts.keys()).join(", ")}, or record.`);
  return start(argument);
}

export function terminalPresentation(game: string): TerminalPresentation | undefined {
  return presentations.get(game);
}
