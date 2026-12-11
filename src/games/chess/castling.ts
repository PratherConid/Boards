import { black, king, rook, white, type Side } from "./pieces.js";

export type ChessVariant = "standard" | "chess960" | "hexagonal";

export interface CastleLine {
  readonly side: Side;
  readonly right: number;
  readonly mark: string;
  readonly from: number;
  readonly to: number;
  readonly rookFrom: number;
  readonly rookTo: number;
  readonly empty: readonly number[];
  readonly transit: readonly number[];
}

function rankSegment(first: number, second: number): number[] {
  const start = Math.min(first, second);
  return Array.from({ length: Math.abs(first - second) + 1 }, (_, offset) => start + offset);
}

function line(side: Side, from: number, rookFrom: number, mark: string): CastleLine {
  const rank = side === white ? 0 : 56;
  const short = rookFrom > from;
  const to = rank + (short ? 6 : 2);
  const rookTo = rank + (short ? 5 : 3);
  const kingPath = rankSegment(from, to);
  const empty = [...new Set([...kingPath, ...rankSegment(rookFrom, rookTo)])].filter(at => at !== from && at !== rookFrom);
  const right = 1 << ((side === white ? 0 : 2) + (short ? 0 : 1));
  return { side, right, from, to, rookFrom, rookTo, empty, transit: [from, ...kingPath.filter(at => at !== from && at !== to)], mark };
}

const conventional = [
  line(white, 4, 7, "K"), line(white, 4, 0, "Q"),
  line(black, 60, 63, "k"), line(black, 60, 56, "q"),
];

function rookFile(character: string, squares: readonly number[], side: Side, kingAt: number, rank: number): number {
  const mark = character.toLowerCase();
  if (mark === "k" || mark === "q") {
    const onRight = mark === "k";
    const candidates = Array.from({ length: 8 }, (_, i) => rank + i)
      .filter(at => squares[at] === side * rook && (onRight ? at > kingAt : at < kingAt));
    return onRight ? candidates.at(-1) ?? -1 : candidates[0] ?? -1;
  }
  return rank + mark.charCodeAt(0) - 97;
}

export function readCastleLines(squares: readonly number[], rights: string, variant: ChessVariant): readonly CastleLine[] {
  if (rights === "-") return [];
  if (variant === "standard") {
    if (!rights || !/^K?Q?k?q?$/.test(rights)) throw new Error("Invalid castling rights.");
    const selected = conventional.filter(rule => rights.includes(rule.mark));
    if (selected.some(rule => squares[rule.from] !== rule.side * king || squares[rule.rookFrom] !== rule.side * rook)) {
      throw new Error("Castling rights require a king and rook on their starting squares.");
    }
    return selected;
  }
  if (!/^[A-HKQa-hkq]{1,4}$/.test(rights)) throw new Error("Invalid Chess960 castling rights.");
  const selected = [...rights].map(character => {
    const side = character === character.toUpperCase() ? white : black;
    const rank = side === white ? 0 : 56;
    const kingAt = squares.indexOf(side * king);
    const rookAt = rookFile(character, squares, side, kingAt, rank);
    if (kingAt < rank || kingAt >= rank + 8 || rookAt < rank || rookAt >= rank + 8 || squares[rookAt] !== side * rook) {
      throw new Error("Chess960 castling rights require a king and the indicated rook on their back rank.");
    }
    const file = String.fromCharCode((side === white ? 65 : 97) + rookAt - rank);
    return line(side, kingAt, rookAt, file);
  });
  if (new Set(selected.map(rule => rule.right)).size !== selected.length) throw new Error("Choose one castling rook per side of each king.");
  return selected.sort((first, second) => first.right - second.right);
}
