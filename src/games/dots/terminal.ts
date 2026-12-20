import type { TerminalPresentation } from "../../terminal/presentation.js";
import { forEachClaimedEdge } from "./board.js";

export const dotsTerminal: TerminalPresentation = {
  lines(board, seats, position) {
    const lines: string[] = [];
    forEachClaimedEdge(board, position, (a, b, color) => {
      lines.push(`${board.vertices[a].label}–${board.vertices[b].label} ${seats[color]}`);
    });
    return [lines.length ? lines.join(" · ") : "No edges claimed", `Score ${position.scores?.join("–") ?? ""}`];
  },
};
