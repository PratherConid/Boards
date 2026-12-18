import type { BoardGraph } from "../../../core/board.js";
import type { GoConfig } from "../config.js";
import { gtpBoard } from "./board.js";

// KataGo's set_position accepts only setup stones connected through their
// own color to an empty neighbor. Boards can start with other setups.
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

function inspect(rules: GoConfig, board: BoardGraph) {
  if (rules.seatCount !== 2 || rules.stones.length !== 2
    || rules.stoneOwners?.some((owners, i) => owners.length !== 1 || owners[0] !== i)) {
    return { error: "GTP needs two players, each owning one stone color." } as const;
  }
  if (rules.turns.length !== 2 || rules.turns[0].player === rules.turns[1].player
    || rules.turns.some(t => t.stones.length !== 1 || t.stones[0] !== t.player + 1 || t.friendly?.length || t.protected?.length)) {
    return { error: "GTP needs alternating turns with ordinary captures." } as const;
  }
  if (rules.forcedPassOnly || rules.maxPlies != null || rules.globalLimits?.some(n => n != null)
    || rules.playerLimits?.some(row => row.some(n => n != null))) {
    return { error: "GTP needs voluntary passes and no placement or ply limits." } as const;
  }
  if ((rules.scoreRule ?? "area") !== "area" || rules.allowSuicide) {
    return { error: "Use area scoring and disable suicide for GTP play." } as const;
  }
  const komi = (rules.komi?.[1] ?? 0) - (rules.komi?.[0] ?? 0);
  if (!Number.isInteger(komi * 2) || Math.abs(komi) > 400) {
    return { error: "KataGo needs a komi difference in half points between −400 and 400." } as const;
  }
  const grid = gtpBoard(board);
  if (!grid) return { error: "GTP needs a rectangular grid with ordinary orthogonal edges." } as const;
  if (rules.setup?.some(Boolean) && !validSetup(rules.setup, board)) {
    return { error: "KataGo needs every group of setup stones to have a liberty." } as const;
  }
  return { grid, komi, ko: rules.koRule ?? "situational" };
}

// Game definitions are immutable. A new draw of the same Cleg program
// has a new board, so it must pass the topology check independently.
const checked = new WeakMap<BoardGraph, { rules: GoConfig; result: ReturnType<typeof inspect> }>();

export function gtpCompatibility(rules: GoConfig, board: BoardGraph) {
  const previous = checked.get(board);
  if (previous?.rules === rules) return previous.result;
  const result = inspect(rules, board);
  checked.set(board, { rules, result });
  return result;
}
