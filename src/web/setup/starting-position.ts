import type { EmbeddedGraph } from "../../core/board.js";
import { uniformIndex } from "../../core/chance.js";
import { element } from "../dom.js";
import type { SetupChanged } from "./fields.js";

export function startingPositionField(game: string) {
  return `<label>Starting Position
    <select id="${game}-start">
      <option value="ordinary">Ordinary</option>
      <option value="randomized">Randomized</option>
      <option value="custom">Custom</option>
    </select>
  </label>`;
}

interface OpeningOptions<Layout> {
  game: string;
  classify(graph: EmbeddedGraph): Layout;
  ordinary(board: Layout): boolean;
  numbered?(board: Layout): { input: HTMLInputElement; count: number } | undefined;
}

/** Keep a random opening stable through preview and rule edits. Custom can use
 * the most recently previewed opening as its starting text. */
export function installStartingPosition<Layout>(options: OpeningOptions<Layout>, changed: SetupChanged) {
  const { game } = options;
  const start = element<HTMLSelectElement>(game + "-start");
  const ordinary = start.querySelector<HTMLOptionElement>('option[value="ordinary"]')!;
  const randomOptions = element(game + "-random-options");
  const customFields = element(game + "-custom");
  let previous: { graph: EmbeddedGraph; board: Layout; key: string } | undefined;
  let random: { key: string; seed: number } | undefined;
  let autoRandom = false;

  start.addEventListener("change", () => { autoRandom = false; changed(); });
  element(game + "-randomize").addEventListener("click", () => { random = undefined; changed(); });

  return {
    begin() { random = undefined; },
    read(graph: EmbeddedGraph) {
      if (previous?.graph !== graph) {
        const board = options.classify(graph);
        previous = { graph, board, key: JSON.stringify(board) };
      }
      const { board, key } = previous;
      const allowed = options.ordinary(board);
      if (!allowed && ordinary.parentElement) {
        autoRandom = start.value === "ordinary";
        if (autoRandom) start.value = "randomized";
        ordinary.remove();
      } else if (allowed && !ordinary.parentElement) {
        start.prepend(ordinary);
        if (autoRandom) start.value = "ordinary";
        autoRandom = false;
      }
      const randomized = start.value === "randomized";
      const custom = start.value === "custom";
      randomOptions.hidden = !randomized;
      customFields.hidden = !custom;
      if (randomized) {
        const numbered = options.numbered?.(board);
        if (random?.key !== key) {
          random = { key, seed: uniformIndex(numbered?.count ?? 2 ** 32) };
          if (numbered) numbered.input.value = String(random.seed);
        }
        if (numbered) {
          const seed = numbered.input.valueAsNumber;
          if (!Number.isInteger(seed) || seed < 0 || seed >= numbered.count) {
            throw new Error(`Choose a position number from 0 to ${numbered.count - 1}.`);
          }
          random.seed = seed;
        }
      } else if (!custom) {
        random = undefined;
      }
      return { board, key, custom, randomized, seed: random?.key === key ? random.seed : undefined };
    },
  };
}
