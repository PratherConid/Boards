import { terminalClegBoard } from "../../terminal/cleg-files.js";
import type { TerminalPresentation } from "../../terminal/presentation.js";
import { goBoardDefaults, rectangleSource } from "../go/config.js";
import { parseGroupSizes, type QuantumGoGameConfig } from "./rules.js";

export async function startQuantumGo(...args: string[]): Promise<QuantumGoGameConfig> {
  const disableAutocollapse = "--no-touch-autocollapse";
  const [boardArg = goBoardDefaults.source, resolution, players, failedPlacement, resolutionOrder, groupSizes, contact] =
    args.filter(arg => arg !== disableAutocollapse);
  if (resolution !== undefined && resolution !== "owner" && resolution !== "random") {
    throw new Error("Choose owner or random group resolution.");
  }
  if (failedPlacement !== undefined && failedPlacement !== "restore"
      && failedPlacement !== "keep" && failedPlacement !== "retry") {
    throw new Error("Choose restore, keep, or retry for failed placements.");
  }
  if (resolutionOrder !== undefined && resolutionOrder !== "opponents-first" && resolutionOrder !== "mover-first") {
    throw new Error("Choose opponents-first or mover-first resolution order.");
  }
  if (contact !== undefined && contact !== "all-colors" && contact !== "opponents-only") {
    throw new Error("Choose all-colors or opponents-only for contact.");
  }
  const source = /^\d+$/.test(boardArg) ? rectangleSource(Number(boardArg), Number(boardArg)) : boardArg;
  const board = await terminalClegBoard(source);
  return {
    game: "quantum-go", board, resolution, resolutionOrder, failedPlacement,
    ...(args.includes(disableAutocollapse) && { touchAutocollapse: false }),
    ...(players !== undefined && { players: Number(players) }),
    ...(groupSizes !== undefined && { groupSizes: parseGroupSizes(groupSizes) }),
    ...(contact !== undefined && { resolveSameColor: contact === "all-colors" }),
  };
}

export const quantumTerminal: TerminalPresentation = {
  symbol: piece => String(piece.color + 1) + (piece.kind === "quantum" ? "#" + piece.label : ""),
};
