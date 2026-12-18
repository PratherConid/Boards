import { initialFen, orthodoxChess, type ChessGameConfig } from "../rules.js";
import type { UciCapabilities } from "./capabilities.js";

export interface UciPosition {
  readonly fen: string;
  readonly chess960: boolean;
}

/** The rules engine has already validated the setup. Canonicalize the six
 * fields because a custom FEN may contain line breaks or uppercase EP files. */
export function inspectUciGame(config: ChessGameConfig): { position: UciPosition; issue?: never }
  | { position?: never; issue: string } {
  if (!orthodoxChess(config)) {
    return { issue: "UCI needs standard 8×8 chess or Chess960, ordinary pieces and moves, and Check Attack on King enabled." };
  }
  const fields = initialFen(config).trim().split(/\s+/);
  if (fields.length !== 6) return { issue: "UCI needs a full FEN starting position." };
  fields[3] = fields[3].toLowerCase();
  const fen = fields.join(" ");
  if (!/^[pnbrqkPNBRQK1-8/]+ [wb] (?:-|[KQkqA-Ha-h]{1,4}) (?:-|[a-h][36]) \d+ \d+$/.test(fen)) {
    return { issue: "The starting position cannot be sent as a UCI FEN." };
  }
  return { position: { fen, chess960: config.variant === "chess960" } };
}

/** FEN parser limits vary between installations, even for the same protocol. */
export function uciPositionIssue(position: UciPosition, capabilities: UciCapabilities) {
  if (position.chess960 && !capabilities.chess960) return "This engine does not support Chess960.";
  const { maxHalfmoveClock, maxFullmoveNumber, standardMaterial } = capabilities.fenLimits;
  const [layout, , , , halfmove, fullmove] = position.fen.split(" ");
  if (maxHalfmoveClock !== undefined && Number(halfmove) > maxHalfmoveClock) {
    return `This engine accepts a FEN halfmove clock up to ${maxHalfmoveClock}.`;
  }
  if (maxFullmoveNumber !== undefined && Number(fullmove) > maxFullmoveNumber) {
    return `This engine accepts a FEN fullmove number up to ${maxFullmoveNumber}.`;
  }
  if (!standardMaterial) return;
  // Boards allows composed armies. Ordinary chess can only gain extra
  // queens, rooks, bishops and knights by promoting missing pawns.
  for (const army of [layout.replace(/[^A-Z]/g, "").toLowerCase(), layout.replace(/[^a-z]/g, "")]) {
    const count = (piece: string) => army.split(piece).length - 1;
    const promoted = ["r", "b", "n", "q"].reduce((n, piece) => n + Math.max(0, count(piece) - (piece === "q" ? 1 : 2)), 0);
    if (count("p") + promoted > 8) return "This engine requires an army possible with eight pawns per side.";
  }
}
