import { incrementalInput } from "../../core/move.js";
import type { GameResult, PieceView, Rules } from "../../core/rules.js";
import { prepareGo, standardGo, type GoPosition } from "../go/config.js";
import { advanceGo, initialGo } from "../go/position.js";
import { encodeQuantum, quantumInputChoices, type QuantumChoice } from "./input.js";
import { measurementResult, outcomes, possibilities, type Measurement, type ObservedCapture } from "./worlds.js";

export interface QuantumGoGameConfig {
  readonly game: "quantum-go";
  readonly size?: number;
  readonly maxWorlds?: number;
}

const percent = new Intl.NumberFormat("en", { style: "percent", maximumFractionDigits: 1 });

interface QuantumPosition {
  readonly worlds: readonly GoPosition[];
  readonly ply: number;
  readonly passes: readonly boolean[];
  readonly used: readonly { readonly actor: number; readonly sites: readonly number[] }[];
  readonly pending: Measurement | null;
  readonly result: GameResult | null;
  readonly observed?: ObservedCapture;
}

function score(world: GoPosition): [number, number] {
  return [world.stones.filter(stone => stone === 1).length, 4 + world.stones.filter(stone => stone === 2).length];
}

function count(position: QuantumPosition): QuantumPosition {
  const [black, white] = score(position.worlds[0]);
  const winners = black === white ? [] : [black > white ? 0 : 1];
  return { ...position, result: { kind: "passes", winners, reason: "Five consecutive passes" }, pending: null };
}

export const quantumDefaults = { size: 9, maxWorlds: 128 } as const;

export function quantumRules(size: number = quantumDefaults.size, maxWorlds: number = quantumDefaults.maxWorlds): Rules<QuantumPosition, QuantumChoice> {
  if (!Number.isInteger(size) || size < 3 || size > 19 || !Number.isInteger(maxWorlds) || maxWorlds < 1 || maxWorlds > 512) {
    throw new Error("Quantum Go supports boards from 3×3 to 19×19 and a limit of 1–512 realities.");
  }
  const settings = prepareGo({ ...standardGo(size), scoreRule: "stone", komi: [0, 4] });
  const { board, seats, stones } = settings;
  const vertexCount = board.vertices.length;
  const initial: QuantumPosition = { worlds: [initialGo(settings)], ply: 0, passes: [], used: [], pending: null, result: null };
  const cache = new WeakMap<QuantumPosition, { pieces: (PieceView | null)[]; eligible: Set<number> }>();

  function roles(position: QuantumPosition) {
    const known = cache.get(position);
    if (known) return known;
    const total = position.worlds.length;
    const black = new Uint32Array(vertexCount);
    const white = new Uint32Array(vertexCount);
    for (const world of position.worlds) {
      for (const [at, stone] of world.stones.entries()) {
        if (stone === 1) black[at]++;
        if (stone === 2) white[at]++;
      }
    }
    const eligible = new Set<number>();
    const pieces: (PieceView | null)[] = board.vertices.map((_, at) => {
      if (black[at] + white[at] < total) eligible.add(at);
      if (!black[at] && !white[at]) return null;
      if (black[at] === total || white[at] === total) return { kind: "stone", color: white[at] === total ? 1 : 0 };
      return { kind: "quantum", color: white[at] > black[at] ? 1 : 0, proportions: [black[at] / total, white[at] / total] };
    });
    const summary = { pieces, eligible };
    cache.set(position, summary);
    return summary;
  }

  const input = incrementalInput<QuantumPosition, QuantumChoice>(vertexCount, [], (position, prefix) =>
    position.pending || position.result ? { next: [] } : quantumInputChoices(
      roles(position).eligible, position.used.filter(move => move.actor === position.ply % 2).map(move => move.sites),
      prefix, at => board.vertices[at].label,
    ), (_, move) => encodeQuantum(move));

  function pass(position: QuantumPosition, intentional: boolean): QuantumPosition {
    const next = {
      ...position, ply: position.ply + 1, passes: [...position.passes, intentional], observed: undefined,
      worlds: position.worlds.map(world => advanceGo(world, settings, undefined, [], 0)),
    };
    if (next.passes.length >= 5) return next.worlds.length === 1 ? count(next)
      : { ...next, pending: { kind: "collapse", reason: "end" } };
    if (next.passes.length >= 2 && next.passes.slice(-2).includes(true) && next.worlds.length > 1) {
      return { ...next, pending: { kind: "collapse", reason: "pass" } };
    }
    return next;
  }

  return {
    id: "quantum-go", version: 1, title: "Quantum Go", board, seats, palette: [], colors: stones.map(stone => stone.color),
    initial: () => initial, input,
    chance: {
      outcomes: position => outcomes(position.worlds, position.pending),
      resolve(position, outcome) {
        if (!position.pending) throw new Error("This position has no measurement.");
        const measured = measurementResult(position.worlds, position.pending, outcome);
        const next = { ...position, ...measured, pending: null };
        if (position.pending.kind === "collapse" && position.pending.reason === "end") return count(next);
        if (next.worlds.length > maxWorlds) return { ...next, pending: { kind: "collapse", reason: "limit" } };
        return next;
      },
    },
    view(position) {
      const total = position.worlds.length;
      const observed = position.observed;
      const report = observed && [
        observed.sites.length ? `Captured ${observed.sites.map(at => board.vertices[at].label).join(", ")}` : "No stones captured",
        `Before measurement · Any capture ${percent.format(observed.captureChance)} · Observed outcome ${percent.format(observed.outcomeChance)}`,
      ];
      return {
        actor: position.result || position.pending ? null : position.ply % 2, result: position.result, ply: position.ply,
        pieces: roles(position).pieces, notice: position.pending ? "Resolving measurement" : `${total} ${total === 1 ? "reality" : "realities"}`,
        ...(observed && { details: report, highlighted: observed.sites }),
        ...(position.result && position.passes.length >= 5 ? { scores: score(position.worlds[0]) } : {}),
      };
    },
    play(position, { selections }) {
      if (!selections.length) return pass(position, true);
      const alternatives = possibilities(position.worlds, settings, selections);
      if (!alternatives) return pass(position, false);
      const worlds = alternatives.map(alternative => alternative.world);
      const next: QuantumPosition = {
        ...position, worlds, ply: position.ply + 1, passes: [], observed: undefined,
        used: [...position.used, { actor: position.ply % 2, sites: selections }],
      };
      if (alternatives.some(alternative => alternative.captures.length)) return { ...next, pending: { kind: "capture", alternatives } };
      if (worlds.length > maxWorlds) return { ...next, pending: { kind: "collapse", reason: "limit" } };
      return next;
    },
    resign(position, actor) {
      if (position.result || position.pending || (actor !== 0 && actor !== 1)) throw new Error("That seat cannot resign.");
      return { ...position, result: { kind: "resignation", winners: [1 - actor], reason: "Resignation" } };
    },
    lastVertices({ fields }) { return fields.sites?.ids ?? []; },
    transitionLabel(_, after, { move }) {
      return after.passes.length && move.fields.sites ? "Involuntary pass" : undefined;
    },
  };
}
