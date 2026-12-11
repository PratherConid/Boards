import type { GameConfig } from "../games/catalog.js";
import { amazonsTerminal } from "../games/amazons/terminal.js";
import { startCheckers } from "../games/checkers/terminal.js";
import { chessStarts, chessTerminal } from "../games/chess/terminal.js";
import { dotsTerminal } from "../games/dots/terminal.js";
import { startGo } from "../games/go/terminal/setup.js";
import { startGomoku } from "../games/gomoku/terminal.js";
import { startHex } from "../games/hex/terminal.js";
import { startQuantumGo } from "../games/quantum-go/terminal.js";
import type { TerminalPresentation } from "./presentation.js";

type Start = (argument?: string) => GameConfig;

const starts = new Map<string, Start>([
  ...Object.entries(chessStarts),
  ["go", startGo],
  ["checkers", startCheckers],
  ["othello", () => ({ game: "othello" })],
  ["gomoku", startGomoku],
  ["hex", startHex],
  ["dots", () => ({ game: "dots" })],
  ["amazons", () => ({ game: "amazons" })],
  ["quantum-go", startQuantumGo],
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
