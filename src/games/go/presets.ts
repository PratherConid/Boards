import { rectangularBoard, triangularBoard, type GraphDefinition } from "../../core/board.js";
import { latticeBoard, twistedSquareBoard } from "../../core/topologies.js";
import { standardGoOptions, type GoOptions } from "./config.js";

export function goBoardPreset(name: string): GraphDefinition {
  switch (name) {
    case "triangle": return triangularBoard(11);
    case "torus": return rectangularBoard(9, 9, true);
    case "twist": return twistedSquareBoard(5, 5, 2);
    case "cube": return latticeBoard([4, 4, 4]);
    case "four-d": return latticeBoard([3, 3, 3, 3], 1);
    default: {
      const size = name === "custom" ? 5 : Number(name);
      return rectangularBoard(size, size);
    }
  }
}

export function goRulesPreset(name: string): GoOptions {
  const base = standardGoOptions();
  switch (name) {
    case "forced": return { ...base, forcedPassOnly: true, komi: [0, 0] };
    case "two-ply": return { ...base, turns: [base.turns[0], base.turns[1], base.turns[1], base.turns[0]], komi: [0, 0] };
    case "tetris": return { ...base, forbiddenGroupSize: 4 };
    case "three": return {
      ...base,
      seats: ["Black", "White", "Red"],
      stones: [...base.stones, { name: "Red", color: "#b65852" }],
      turns: [...base.turns, { player: 2, stones: [3] }],
      komi: [0, 3, 6],
    };
    case "four": return {
      ...base,
      stones: [...base.stones, { name: "Jade", color: "#438670" }, { name: "Gold", color: "#dab052" }],
      turns: [...base.turns, { player: 0, stones: [3] }, { player: 1, stones: [4] }],
      komi: [0, 0],
    };
    case "friend":
    case "coin": return {
      ...base,
      stones: [...base.stones, { name: name === "friend" ? "Friend" : "Coin", color: "#b78233" }],
      turns: base.turns.map(turn => ({ ...turn, stones: [...turn.stones, 3], protected: [3], friendly: name === "friend" ? [3] : [] })),
      playerLimits: [[null, null], [null, null], [3, 3]],
      stoneOwners: [[0], [1], []],
      komi: [0, 0],
    };
    default: return base;
  }
}
