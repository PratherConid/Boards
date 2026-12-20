import type { RecordEvent } from "../core/game-tree.js";
import type { OpenGame } from "./catalog.js";

export function exchangeLines(game: OpenGame, head: number, include: (event: RecordEvent) => boolean) {
  const live = new Map<number, number>();
  for (let node = game.describe(head); node.parent !== null; node = game.describe(node.parent)) {
    live.set(node.parent, node.id);
  }
  const history = game.record().nodes;
  const event = (id: number): RecordEvent | undefined => history[id - 1]?.event;
  const children = (parent: number): readonly number[] => {
    const ids = game.describe(parent).children.filter(id => include(history[id - 1].event));
    const preferred = live.get(parent);
    if (preferred === undefined) return ids;
    return ids.includes(preferred) ? [preferred, ...ids.filter(id => id !== preferred)] : [];
  };
  let leaf = 0;
  for (let next = children(leaf)[0]; next !== undefined; next = children(leaf)[0]) leaf = next;
  const terminal = game.summary(head).result ? head : leaf;
  return { children, event, terminal };
}
