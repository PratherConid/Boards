import type { EmbeddedGraph } from "../../core/board.js";
import { uniformIndex } from "../../core/chance.js";
import { element } from "../dom.js";
import type { SetupChanged } from "./fields.js";

interface OpeningOptions<Layout> {
  game: string;
  classify(graph: EmbeddedGraph): Layout;
  ordinary?(board: Layout): boolean;
  randomize?: { control: HTMLInputElement; opening: string };
}

/** Keep a random opening stable through preview and rule edits. Custom can use
 * the most recently previewed opening as its starting text. */
export function installStartingPosition<Layout>(options: OpeningOptions<Layout>, changed: SetupChanged) {
  const { game } = options;
  const randomize = options.randomize?.control;
  const start = element<HTMLSelectElement>(game + "-start");
  const ordinary = start.querySelector<HTMLOptionElement>('option[value="ordinary"]');
  const randomOptions = element(game + "-random-options");
  const customFields = element(game + "-custom");
  let previous: { graph: EmbeddedGraph; board: Layout; key: string } | undefined;
  let random: { key: string; seed: number } | undefined;
  let autoRandom = false;

  function showOptions() {
    const custom = start.value === "custom";
    const allowShuffle = start.value === options.randomize?.opening;
    const randomized = randomize ? allowShuffle && randomize.checked : start.value === "randomized";
    if (randomize) {
      randomize.disabled = !allowShuffle;
      element(game + "-randomized-label").hidden = !allowShuffle;
    }
    randomOptions.hidden = !randomized;
    customFields.hidden = !custom;
    return { custom, randomized };
  }

  start.addEventListener("change", () => { autoRandom = false; showOptions(); changed(); });
  randomize?.addEventListener("change", showOptions);
  element(game + "-randomize").addEventListener("click", () => { random = undefined; changed(); });

  return {
    begin() { random = undefined; },
    apply(graph: EmbeddedGraph) {
      if (previous?.graph !== graph) {
        const board = options.classify(graph);
        previous = { graph, board, key: JSON.stringify(board) };
      }
      const { board, key } = previous;
      const allowed = options.ordinary?.(board);
      if (!allowed && ordinary?.parentElement) {
        autoRandom = start.value === "ordinary";
        if (autoRandom) start.value = "randomized";
        ordinary.remove();
      } else if (allowed && ordinary && !ordinary.parentElement) {
        start.prepend(ordinary);
        if (autoRandom) start.value = "ordinary";
        autoRandom = false;
      }
      const { custom, randomized } = showOptions();
      if (randomized && random?.key !== key) {
        random = { key, seed: uniformIndex(2 ** 32) };
      } else if (!randomized && !custom) {
        random = undefined;
      }
      return { board, key, name: start.value, custom, seed: random?.key === key ? random.seed : undefined };
    },
  };
}
