import { maxBoardVertices } from "../../board.js";

const maxSteps = 2_000_000;
const maxMatrixBytes = 320 * 1024 * 1024;

let budget: { steps: number; matrixBytes: number } | undefined;

export function withinClegBudget<T>(run: () => T): T {
  const previous = budget;
  budget = { steps: maxSteps, matrixBytes: maxMatrixBytes };
  try { return run(); }
  finally { budget = previous; }
}

export function spendSteps(count = 1): void {
  if (budget && (budget.steps -= count) < 0) throw new Error("Cleg exceeded its evaluation budget.");
}

export function checkBoardSize(count: number): void {
  if (!Number.isSafeInteger(count) || count < 0 || count > maxBoardVertices) {
    throw new Error(`A Cleg board can have at most ${maxBoardVertices.toLocaleString("en-US")} vertices.`);
  }
}

export function reserveAdjacency(count: number): void {
  checkBoardSize(count);
  if (budget && (budget.matrixBytes -= count * count) < 0) {
    throw new Error("Cleg exceeded its adjacency allocation budget.");
  }
}

export function latticeSize(dimensions: readonly number[]): number {
  if (!dimensions.length || dimensions.some(size => !Number.isSafeInteger(size) || size < 1)) {
    throw new Error("Cleg lattice dimensions must be positive integers.");
  }
  const count = dimensions.reduce((total, size) => total * size, 1);
  spendSteps(count * dimensions.length);
  return count;
}
