/** Exercise the runtime loader with one synthetic unit and no trained data. */
export function testCheckpoint() {
  return {
    format: "boards-pointwise-v1", encoder: "othello-v1",
    hidden: [Array.from({ length: 16 }, (_, i) => i / 100)],
    bias: [0], policy: [1], value: [0.1], valueBias: 0,
  };
}
