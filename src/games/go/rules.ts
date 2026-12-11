import { enumeratedInput, pass, type MoveChoice } from "../../core/move.js";
import type { GameResult, Rules } from "../../core/rules.js";
import { prepareGo, type GoConfig, type GoPosition, type GoSettings } from "./config.js";
import { goPlacements, type Placement } from "./movement.js";
import { placeStone, stoneId, type GoPlacement } from "./move.js";
import { advanceGo, initialGo } from "./position.js";
import { scoreGo } from "./scoring.js";

const scoring = { stone: "Stones only", territoryonly: "Territory only", area: "Area", territory: "Territory and captures" };
const ko = { simple: "Simple ko", situational: "Situational superko", positional: "Positional superko" };

interface Available extends MoveChoice<GoPlacement | typeof pass> {
  readonly placement?: Placement;
  readonly captures: readonly number[];
}

export function goRules(config: GoConfig): Rules<GoPosition, Available> {
  return goRulesFromSettings(prepareGo(config));
}

export function goRulesFromSettings(settings: GoSettings): Rules<GoPosition, Available> {
  const { board, stones, seats, turns, maxPlies } = settings;
  const initial = initialGo(settings);
  const turn = (position: GoPosition) => turns[position.ply % turns.length];
  const palette = stones.map((stone, index) => ({ id: stoneId(index + 1), label: stone.name }));
  let legalCache: { position: GoPosition; choices: Available[] } | undefined;
  const scoreCache = new WeakMap<GoPosition, ReturnType<typeof scoreGo>>();

  function score(position: GoPosition) {
    const known = scoreCache.get(position);
    if (known) return known;
    const next = scoreGo(position, settings);
    scoreCache.set(position, next);
    return next;
  }

  function result(position: GoPosition): GameResult | null {
    const remaining = seats.flatMap((_, seat) => position.resigned.includes(seat) ? [] : [seat]);
    if (remaining.length <= 1) return { kind: "resignation", reason: "Resignation", winners: remaining };
    const limited = maxPlies !== null && position.ply >= maxPlies;
    if (!limited && position.passes < turns.length) return null;
    const { scores } = score(position);
    const highest = Math.max(...remaining.map(seat => scores[seat]));
    const winners = remaining.filter(seat => scores[seat] === highest);
    return limited ? { kind: "move-limit", reason: "Move limit reached", winners }
      : { kind: "passes", reason: "All turns passed", winners };
  }

  function legal(position: GoPosition) {
    if (legalCache?.position === position) return legalCache;
    if (result(position)) return { choices: [] };
    const { placements, passCaptures } = goPlacements(position, settings);
    const counts = new Map<number, number>();
    for (const { vertex } of placements) counts.set(vertex, (counts.get(vertex) ?? 0) + 1);
    const choices: Available[] = placements.map(placement => {
      const { stone, vertex: at } = placement;
      const selections = counts.get(at) === 1 ? [at] : [at, board.vertices.length + stone - 1];
      return {
        move: placeStone(at, stone), captures: placement.captures,
        selections, label: `${stones[stone - 1].name} ${board.vertices[at].label}`, placement,
      };
    });
    if (!settings.forcedPassOnly || placements.length === 0) {
      const captures = position.passes + 1 < turns.length ? passCaptures : [];
      choices.push({ move: pass, selections: [], label: "Pass", captures });
    }
    return legalCache = { position, choices };
  }

  const input = enumeratedInput(board.vertices.length, palette, (position: GoPosition) => legal(position).choices);
  return {
    id: "go", version: 1, title: "Go",
    board, seats, palette, colors: stones.map(stone => stone.color),
    settings: [
      { label: "Scoring", value: scoring[settings.scoreRule] },
      { label: "Ko", value: ko[settings.koRule] },
      { label: "Komi", value: settings.komi.map((value, id) => `${seats[id]} ${value}`).join(", ") },
      { label: "Turns per cycle", value: String(turns.length) },
      ...(settings.forcedPassOnly ? [{ label: "Passing", value: "Only when forced" }] : []),
      ...(settings.allowSuicide ? [{ label: "Self-capture", value: "Allowed" }] : []),
      ...(maxPlies === null ? [] : [{ label: "Move limit", value: String(maxPlies) }]),
    ],
    initial: () => initial,
    view(position) {
      const end = result(position);
      return {
        actor: end ? null : turn(position).player, result: end, ply: position.ply,
        pieces: position.stones.map(stone => stone ? { kind: "stone", color: stone - 1, label: stones[stone - 1].name } : null),
        ...score(position), captures: position.captures, resigned: position.resigned,
      };
    },
    input,
    play(position, { placement, captures }) {
      return advanceGo(position, settings, placement, captures, placement ? 0 : position.passes + 1);
    },
    resign(position, actor) {
      if (!Number.isInteger(actor) || actor < 0 || actor >= seats.length || position.resigned.includes(actor) || result(position)) {
        throw new Error("That seat cannot resign.");
      }
      return { ...position, resigned: [...position.resigned, actor] };
    },
    forcedMove(position) {
      return !result(position) && position.resigned.includes(turn(position).player) ? pass : undefined;
    },
    retainedResignations(previous, target) {
      return previous.resigned.filter(actor => !target.resigned.includes(actor));
    },
    lastVertices(move) {
      const selection = move.fields.at;
      return selection?.kind === "vertex" ? [selection.id] : [];
    },
  };
}
