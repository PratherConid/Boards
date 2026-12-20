import type { GameRequest } from "../games/catalog.js";
import { amazonsTerminal } from "../games/amazons/terminal.js";
import { startCheckers } from "../games/checkers/terminal.js";
import { chessStarts, chessTerminal } from "../games/chess/terminal.js";
import { dotsTerminal } from "../games/dots/terminal.js";
import { startGo } from "../games/go/terminal/setup.js";
import { startGomoku } from "../games/gomoku/terminal.js";
import { startHex } from "../games/hex/terminal.js";
import { quantumTerminal, startQuantumGo } from "../games/quantum-go/terminal.js";
import type { TerminalPresentation } from "./presentation.js";

type Start = (...args: string[]) => GameRequest | Promise<GameRequest>;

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
  ["quantum-go", quantumTerminal],
  ["chess", chessTerminal], ["dots", dotsTerminal], ["amazons", amazonsTerminal],
]);

export async function terminalConfig(game: string, ...args: string[]): Promise<GameRequest> {
  const start = starts.get(game);
  if (!start) throw new Error(`Choose ${Array.from(starts.keys()).join(", ")}, or record.`);
  return start(...args);
}

export function terminalPresentation(game: string): TerminalPresentation | undefined {
  return presentations.get(game);
}
