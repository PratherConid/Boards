import { Engine } from "#engine";
import type { RecordEvent } from "../core/game-tree.js";
import { freezeRecord, recordKey } from "../core/record.js";
import type { Selection } from "../ai/types.js";
import type { EngineReport } from "../ai/protocol.js";
import type { Observation, Prediction, Predictor } from "../ai/inference.js";
import type { BoardGraph, EmbeddedGraph } from "../core/board.js";
import type { GridDimensions } from "../core/grid.js";
import type { Id64 } from "../core/id.js";
import type { ActionId, ActionView, Move, MoveChoice, MoveInput } from "../core/move.js";
import type { BoardView, RuleEvent, Transition } from "../core/rules.js";
import type { Initialization, ModelTarget, Puct, StoredPosition } from "../core/views.generated.js";
import type { GameDetails, GameId, GameRequest } from "../games/definition.js";

export interface Binding {
  request(input: string): string;
}

export type { StoredPosition };

type At = { position: Id64 };
type Draft = At & { actions: readonly ActionId[] };
type SearchInput = Pick<Draft, "actions"> & ({ operation: "play"; temperature: number } | { operation: "review" }) & {
  seed: number; visits: number; timeMs?: number; ownership?: boolean; puct?: Puct;
  /** Built-in evaluators accept game-specific settings. Neural models supply their own. */
  utility?: Readonly<Record<string, unknown>>;
  searchUtility?: Readonly<Record<string, unknown>>;
};
type SearchReply = EngineReport<"mcts"> | { ticket: Id64; input: Observation };
type GameInitialization<K extends GameId> = Initialization<unknown> & GameDetails<K>;

/** Each operation pairs its request fields with its only possible success reply. */
interface Queries {
  view: [At, BoardView];
  inspect: [Draft, ActionView];
  preview: [Draft, BoardView["pieces"] | null];
  decode: [Draft, MoveChoice];
  validate: [At & { move: Move }, MoveChoice];
  randomMove: [At & { seed: number }, Move | null];
  notation: [At & { text: string }, Move];
  retained: [At & { target: Id64 }, readonly number[]];
  sample: [Draft & { algorithm: string; seed: number }, MoveChoice];
  evaluator: [{ id: string; checkpoint?: object }, null];
  matchModels: [{ id: string; targets: readonly ModelTarget[] }, readonly boolean[]];
  analyze: [At & SearchInput, SearchReply];
  resume: [{ ticket: Id64; prediction: Prediction }, SearchReply];
  cancel: [object, null];
}

interface Operations<K extends GameId> extends Queries {
  init: [{ config: GameRequest<K> }, GameInitialization<K>];
  apply: [At & { event: RuleEvent }, Transition<StoredPosition>];
  rollback: [{ checkpoint: Id64 }, null];
}

interface BoardOperations {
  grid: [{ grid: GridDimensions; layout: "rectangle" | "cylinder" | "torus" | "hex" }, BoardGraph];
  cleg: [{ source: string; seed: number | null }, EmbeddedGraph | { font: string }];
  clegFaces: [{ board: EmbeddedGraph; source: string; seed: number }, readonly (readonly number[])[]];
}

/** Native and WebAssembly bindings share this single JSON boundary. */
export function readReply<T>(text: string): T {
  const reply = JSON.parse(text) as { Ok: T } | { Err: string };
  if ("Err" in reply) throw new Error(reply.Err);
  return reply.Ok;
}

function connect<Ops extends { [K in keyof Ops]: [object, unknown] }>(binding: Binding) {
  return <K extends keyof Ops>(op: K, fields: Ops[K][0]): Ops[K][1] =>
    readReply(binding.request(JSON.stringify({ ...fields, op })));
}

export const boardChannel = (binding: Binding) => connect<BoardOperations>(binding);

/** A single store belongs to one game and one host. Only Rust interprets
 * handles and rollback checkpoints. Neither is a tree node or event count. */
export function gameClient<K extends GameId>(config: GameRequest<K>, binding: Binding = new Engine()) {
  const send = connect<Operations<K>>(binding);
  const info = freezeRecord(send("init", { config }));
  let tip = info.root;
  return {
    info,
    query: <Op extends keyof Queries>(op: Op, fields: Queries[Op][0]): Queries[Op][1] => send(op, fields),
    input({ handle: position }: StoredPosition): MoveInput {
      return {
        inspect: actions => send("inspect", { position, actions }),
        decode: actions => send("decode", { position, actions }),
        validate: move => send("validate", { position, move }),
      };
    },
    checkpoint: () => tip,
    rollback(point: StoredPosition) {
      if (point !== tip) send("rollback", { checkpoint: point.checkpoint });
      tip = point;
    },
    apply(parent: StoredPosition, event: RuleEvent) {
      const result = freezeRecord(send("apply", { position: parent.handle, event }));
      tip = result.position;
      return result;
    },
  };
}

/** Isolated workers retain only one line. A failed suffix leaves the common
 * prefix ready for the next request, including any pending chance event. */
export function lineClient(config: GameRequest, binding?: Binding) {
  const client = gameClient(config, binding);
  const entries: { key: string; point: StoredPosition; event: RuleEvent }[] = [];
  let selected: Selection | undefined;
  return {
    select(evaluator: string, model?: Predictor["model"]) {
      if (selected?.evaluator === evaluator && selected.checkpointId === model?.id) return;
      client.query("evaluator", { id: evaluator, checkpoint: model?.spec });
      selected = { evaluator, checkpointId: model?.id };
    },
    sample: (fields: Omit<Queries["sample"][0], "position">) =>
      client.query("sample", { position: client.checkpoint().handle, ...fields }),
    analyze: (fields: SearchInput) =>
      client.query("analyze", { position: client.checkpoint().handle, ...fields }),
    resume: (fields: Queries["resume"][0]) => client.query("resume", fields),
    cancel: () => client.query("cancel", {}),
    turn() {
      const { board, resolved: config, metadata } = client.info;
      return { board, config, metadata, line: entries.map(e => e.event), input: client.input(client.checkpoint()) };
    },
    replay(events: readonly RecordEvent[]) {
      const keys = events.map(recordKey);
      let shared = 0;
      while (shared < entries.length && entries[shared].key === keys[shared]) shared++;
      const base = entries[shared - 1]?.point ?? client.info.root;
      client.rollback(base);
      entries.length = shared;
      try {
        for (let i = shared; i < events.length; i++) {
          const event = events[i];
          if (event.kind === "recorded-result") throw new Error("Cannot search past an imported result.");
          const next = client.apply(client.checkpoint(), event);
          entries.push({ key: keys[i], point: next.position, event: next.event });
        }
        return client.checkpoint();
      } catch (error) {
        client.rollback(base);
        entries.length = shared;
        throw error;
      }
    },
  };
}
