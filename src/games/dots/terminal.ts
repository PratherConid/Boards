import type { TerminalPresentation } from "../../terminal/presentation.js";

export const dotsTerminal: TerminalPresentation = {
  lines(board, seats, position) {
    if (position.game !== "dots") return undefined;
    const { decoration } = position;
    const lines = board.edges.flatMap(([a, b], id) => {
      const color = decoration.edgeColors[id];
      return color === null ? [] : [`${board.vertices[a].label}–${board.vertices[b].label} ${seats[color]}`];
    });
    return [lines.length ? lines.join(" · ") : "No edges claimed", `Score ${position.scores?.join("–") ?? ""}`];
  },
};
