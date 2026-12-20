import type { GameDefinition, GameDetails, GameId, GameRequest } from "../games/definition.js";
import type { RuleOperations, Rules } from "../core/rules.js";
import { gameClient, type StoredPosition } from "./transport.js";

export function engineRules<K extends GameId>(config: GameRequest<K>):
  Rules<StoredPosition, GameDefinition<K>> & GameDetails<K> {
  const { info, input, apply, checkpoint, rollback, query } = gameClient<K>(config);
  const { features } = info;
  const operations: RuleOperations<StoredPosition> = {
    initial: info.root,
    allowAgreedDraw: features.draw,
    input, apply, checkpoint, rollback,
    matchModels: (id, targets) => query("matchModels", { id, targets }),
    randomMove: ({ handle }, seed) => query("randomMove", { position: handle, seed }),
    view: ({ handle }) => query("view", { position: handle }),
    readNotation: features.notation ? ({ handle }, text) => query("notation", { position: handle, text }) : undefined,
    preview: features.preview ? ({ handle }, actions) => query("preview", { position: handle, actions }) ?? undefined : undefined,
    retainedResignations: features.retained ? ({ handle }, target) =>
      query("retained", { position: handle, target: target.handle }) : undefined,
  };
  return { ...info, ...operations };
}
