import type { RecordEvent } from "../../../core/game-tree.js";
import { indexOfId } from "../../../core/id.js";
import type { OpenGame } from "../../catalog.js";
import { parseSquare } from "../position.js";

export const uciMovePattern = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/;
const promotions = new Map([["q", "queen"], ["r", "rook"], ["b", "bishop"], ["n", "knight"]]);

/** Standard castling selects the king's destination. Chess960 selects
 * the rook. Both encodings coincide with Boards' canonical squares field. */
export function uciMoves(game: OpenGame, line: readonly RecordEvent[]) {
  const { vertices } = game.info.board;
  return line.map(event => {
    if (event.kind !== "move") throw new Error("UCI cannot replay this game event.");
    const { squares, promotion, command } = event.move.fields;
    if (command || squares?.kind !== "vertices" || squares.ids.length !== 2) throw new Error("Invalid UCI move.");
    const move = squares.ids.map(id => vertices[indexOfId(id)].label).join("");
    if (!promotion) return move;
    if (promotion.kind === "option") {
      for (const [symbol, piece] of promotions) if (piece === promotion.id) return move + symbol;
    }
    throw new Error("Invalid UCI promotion.");
  });
}

export function uciChoice(game: OpenGame, node: number, move: string) {
  const match = uciMovePattern.exec(move);
  if (!match) throw new Error("The UCI engine returned an invalid move.");
  const selections = [parseSquare(match[1])!, parseSquare(match[2])!];
  const { options, finish } = game.actions(node, selections);
  if (match[3]) {
    const promote = options.find(item => item.id === promotions.get(match[3]));
    if (!promote) throw new Error("The UCI engine returned an illegal promotion.");
    selections.push(promote.action);
  }
  return game.validate(node, [...selections, finish]);
}
