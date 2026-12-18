import { indexOfId, type Id64 } from "../core/id.js";
import { channel } from "./transport.js";
import type { ActionId, Move, MoveChoice } from "../core/move.js";
import type { PieceView, Rules } from "../core/rules.js";

type EngineRules = Rules<number>;
type Info = Pick<EngineRules, "id" | "version" | "title" | "samplers" | "evaluators" | "seats" | "colors" | "palette" | "board" | "markers" | "settings">;
type Feature = "chance" | "preview" | "draw" | "retained" | "forced" | "notation" | "transition";
type Initialization<Resolved> = Info & { features: Record<Feature, boolean>; resolved: Resolved };

type Transition =
  | { op: "play"; move: Move }
  | { op: "resign" | "timeout"; actor: number }
  | { op: "resolve"; outcome: string }
  | { op: "draw" };

type Query =
  | { op: "init"; config: object }
  | { op: "rollback"; length: number }
  | { op: "inspect" | "decode" | "preview"; actions: readonly ActionId[] }
  | { op: "validate" | "transition"; move: Move }
  | { op: "randomMove"; seed: number }
  | { op: "notation"; text: string }
  | { op: "retained"; target: number }
  | { op: "actor" | "view" | "outcomes" | "forced" }
  | Transition;

/** Each instance owns a position store. Handles are private to this game and never enter records. */
export function engineRules<Resolved = undefined, Extra extends object = object>(config: object):
  EngineRules & { resolved: Resolved } & Omit<Extra, "features"> {
  const send = channel();
  function query<T>(position: number, request: Query): T {
    return send<T>({ position, ...request });
  }

  const { features, ...info } = query<Initialization<Resolved> & Extra>(0, { op: "init", config });
  let length = 1;
  function append(position: number, request: Transition) {
    const next = indexOfId(query<Id64>(position, request));
    length = next + 1;
    return next;
  }

  return {
    ...info,
    initial: () => 0,
    checkpoint: () => length,
    rollback(size) {
      if (length > size) query(0, { op: "rollback", length: size });
      length = size;
    },
    actor: position => query(position, { op: "actor" }),
    randomMove: (position, seed) => query(position, { op: "randomMove", seed }),
    view: position => query(position, { op: "view" }),
    input: {
      inspect: (position, actions) => query(position, { op: "inspect", actions }),
      decode: (position, actions) => query<MoveChoice>(position, { op: "decode", actions }),
      validate: (position, move) => query<MoveChoice>(position, { op: "validate", move }),
    },
    play: (position, { move }) => append(position, { op: "play", move }),
    resign: (position, actor) => append(position, { op: "resign", actor }),
    timeout: (position, actor) => append(position, { op: "timeout", actor }),
    agreeDraw: features.draw ? position => append(position, { op: "draw" }) : undefined,
    readNotation: features.notation ? (position, text) => query(position, { op: "notation", text }) : undefined,
    preview: features.preview ? (position, actions) =>
      query<(PieceView | null)[] | null>(position, { op: "preview", actions }) ?? undefined : undefined,
    transitionLabel: features.transition ? (_, position, { move }) =>
      query<string | null>(position, { op: "transition", move }) ?? undefined : undefined,
    retainedResignations: features.retained ? (position, target) => query(position, { op: "retained", target }) : undefined,
    forcedMove: features.forced ? position => query<Move | null>(position, { op: "forced" }) ?? undefined : undefined,
    chance: features.chance ? {
      outcomes: position => query(position, { op: "outcomes" }),
      resolve: (position, outcome) => append(position, { op: "resolve", outcome }),
    } : undefined,
  };
}
