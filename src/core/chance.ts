export interface ChanceOutcome {
  readonly id: string;
  readonly label: string;
  readonly weight: number;
}

export interface ChanceRules<Position> {
  outcomes(position: Position): readonly ChanceOutcome[];
  resolve(position: Position, outcome: string): Position;
}

export type RandomIndex = (size: number) => number;

export function uniformIndex(size: number): number {
  if (!Number.isSafeInteger(size) || size < 1 || size > 2 ** 32) throw new Error("Invalid random choice size.");
  const limit = Math.floor(2 ** 32 / size) * size;
  const buffer = new Uint32Array(1);
  do { globalThis.crypto.getRandomValues(buffer); } while (buffer[0] >= limit);
  return buffer[0] % size;
}

export function sampleOutcome(outcomes: readonly ChanceOutcome[], random: RandomIndex): ChanceOutcome {
  if (outcomes.some(outcome => !Number.isSafeInteger(outcome.weight) || outcome.weight < 1)) {
    throw new Error("Chance outcomes need positive integer weights.");
  }
  const total = outcomes.reduce((sum, outcome) => sum + outcome.weight, 0);
  if (!Number.isSafeInteger(total) || total < 1 || total > 2 ** 32) throw new Error("Invalid chance weight total.");
  let pick = random(total);
  if (!Number.isSafeInteger(pick) || pick < 0 || pick >= total) throw new Error("Random choice is outside its range.");
  for (const outcome of outcomes) {
    if (pick < outcome.weight) return outcome;
    pick -= outcome.weight;
  }
  throw new Error("Unknown chance outcome.");
}
