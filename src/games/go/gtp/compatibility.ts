import type { BoardGraph } from "../../../core/board.js";
import type { GoDefinition, KoRule } from "../config.js";
import { externalScoring, type ExternalScoring } from "../external-scoring.js";
import { gtpBoard } from "./board.js";
import type { GtpCapabilities } from "./capabilities.js";

type Rules = GoDefinition["rules"];

export interface GtpPosition {
  readonly width: number;
  readonly height: number;
  readonly ko: KoRule;
  readonly scoring: ExternalScoring;
  readonly suicide: boolean;
  readonly komi: number;
  readonly initial: readonly string[];
}

export const gtpColor = (seat: number) => seat === 0 ? "B" : "W";

// The supported set_position format requires setup stones connected through
// their own color to an empty neighbor. Boards can start with other setups.
function validSetup(stones: readonly number[], board: BoardGraph) {
  const reachable = new Set<number>();
  stones.forEach((color, site) => {
    if (color && board.neighbors[site].some(i => !stones[i])) reachable.add(site);
  });
  for (const site of reachable) {
    for (const next of board.neighbors[site]) {
      if (stones[next] === stones[site]) reachable.add(next);
    }
  }
  return stones.every((color, i) => !color || reachable.has(i));
}

function inspect(rules: Rules, board: BoardGraph) {
  if (rules.seatCount !== 2 || rules.stones.length !== 2) {
    return { error: "GTP needs two players, each owning one stone color." } as const;
  }
  const scoring = externalScoring(rules.scoring);
  if (!scoring) return { error: "GTP cannot represent these scoring weights." } as const;
  if (rules.turns.length !== 2 || rules.turns[0].player === rules.turns[1].player
    || rules.turns.some(t => t.stones.length !== 1 || t.stones[0] !== t.player + 1 || t.friendly.length || t.protected.length)) {
    return { error: "GTP needs alternating turns with ordinary captures." } as const;
  }
  if (rules.forcedPassOnly || rules.maxPlies != null || rules.globalLimits.some(n => n != null)
    || rules.playerLimits.some(row => row.some(n => n != null))) {
    return { error: "GTP needs voluntary passes and no placement or ply limits." } as const;
  }
  const grid = gtpBoard(board);
  if (!grid) return { error: "GTP needs a rectangular grid with ordinary orthogonal edges." } as const;
  if (rules.setup.some(Boolean) && !validSetup(rules.setup, board)) {
    return { error: "GTP set_position needs every group of setup stones to have a liberty." } as const;
  }
  const position: GtpPosition = {
    width: grid.width, height: grid.height, ko: rules.koRule,
    scoring, suicide: rules.allowSuicide,
    komi: rules.komi[1] - rules.komi[0],
    initial: rules.setup.flatMap((stone, i) => stone ? [gtpColor(stone - 1) + " " + grid.points[i]] : []),
  };
  return { grid, position };
}

// Game definitions are immutable. A new draw of the same Cleg program
// has a new board, so it must pass the topology check independently.
const checked = new WeakMap<BoardGraph, { rules: Rules; result: ReturnType<typeof inspect> }>();

export function inspectGtpGame(rules: Rules, board: BoardGraph) {
  const previous = checked.get(board);
  if (previous?.rules === rules) return previous.result;
  const result = inspect(rules, board);
  checked.set(board, { rules, result });
  return result;
}

/** Use the same check for the browser, saved seats and the normalized turn
 * received by the server. Never infer an engine's limits from its name. */
export function gtpPositionIssue(position: GtpPosition, capabilities: GtpCapabilities, gnuGoMonteCarlo = false): string | undefined {
  const { width, height, ko, scoring, suicide, komi, initial } = position;
  const { rules, boardSizes, komi: range } = capabilities;
  if (width !== height && !capabilities.rectangular) return "This engine needs a square board.";
  if (gnuGoMonteCarlo && (width !== height || width > 9)) {
    return "Monte Carlo needs a square board up to 9×9. Turn it off or choose a smaller square board.";
  }
  if (boardSizes) {
    if ("min" in boardSizes) {
      if (Math.min(width, height) < boardSizes.min || Math.max(width, height) > boardSizes.max) {
        return `This engine supports side lengths from ${boardSizes.min} to ${boardSizes.max}.`;
      }
    } else if (!boardSizes.includes(width) || !boardSizes.includes(height)) {
      return `This engine supports side lengths of ${boardSizes.join(", ")}.`;
    }
  }
  if (!rules.ko.includes(ko)) return `This engine supports these ko rules only — ${rules.ko.join(", ")}.`;
  if (scoring !== rules.scoring) return `This engine needs ${rules.scoring} scoring.`;
  if (suicide !== rules.suicide) return `This engine needs suicide ${rules.suicide ? "enabled" : "disabled"}.`;
  if (!Number.isFinite(komi)) return "GTP needs a finite komi difference.";
  if (range) {
    if (komi < range.min || komi > range.max) return `This engine needs komi between ${range.min} and ${range.max}.`;
    if (range.step) {
      const n = komi / range.step;
      if (Math.abs(n - Math.round(n)) > 1e-9) return `This engine needs komi in multiples of ${range.step}.`;
    }
  }
  if (initial.length && !capabilities.setup) return "This engine cannot load setup stones.";
}
