import { goStonePalette, standardGoSettings, type GoRuleSettings } from "./config.js";

export interface GoRulePreset {
  readonly label: string;
  readonly rules: GoRuleSettings;
  /** Indexed by stone color, then seat. Defaults to the identity matrix. */
  readonly owners?: readonly (readonly boolean[])[];
}

export function presetOwners({ rules, owners }: GoRulePreset): boolean[][] {
  if (owners) return owners.map(row => [...row]);
  return rules.stones.map((_, color) => Array.from({ length: rules.seatCount }, (_, seat) => seat === color));
}

const standard = standardGoSettings();
const twoSeats: GoRuleSettings = { ...standard, komi: [0, 0] };
const [first, second] = twoSeats.turns;
const twoPly = [0, 1, 1, 0] as const;
const altTwoPly = [0, 0, 1, 1] as const;
const threeSeats: GoRuleSettings = {
  seatCount: 3,
  stones: goStonePalette.slice(0, 3),
  turns: [first, second, { player: 2, stones: [3] }],
  komi: [0, 0, 0],
};

type FourTurnCycle = readonly [number, number, number, number];

function twoColorGo(label: string, players: FourTurnCycle): GoRulePreset {
  return { label, rules: { ...twoSeats, turns: players.map(player => twoSeats.turns[player]) } };
}

function fourColorGo(label: string, players: FourTurnCycle): GoRulePreset {
  return {
    label,
    owners: players.map(player => [player === 0, player === 1]),
    rules: {
      ...twoSeats,
      stones: [...twoSeats.stones, goStonePalette[3], goStonePalette[4]],
      turns: players.map((player, index) => ({ player, stones: [index + 1] })),
    },
  };
}

function offerAllColors(base: GoRuleSettings): GoRuleSettings {
  const stones = base.stones.map((_, index) => index + 1);
  return { ...base, turns: base.turns.map(turn => ({ ...turn, stones })) };
}

function sabotago(limit: number) {
  return {
    label: `${limit} Sabotago`,
    rules: { ...offerAllColors(standard), playerLimits: [[null, limit], [limit, null]] },
  };
}

const fourColors = fourColorGo("Four-color Go", [0, 1, 0, 1]);
const freeColor = offerAllColors(twoSeats);
const coin: GoRuleSettings = {
  ...twoSeats,
  stones: [...twoSeats.stones, "#b78233"],
  turns: twoSeats.turns.map(turn => ({ ...turn, stones: [...turn.stones, 3], protected: [3], friendly: [] })),
  playerLimits: [[null, null], [null, null], [3, 3]],
};

export const goRulePresets: Readonly<Record<string, GoRulePreset>> = {
  standard: { label: "Go", rules: standard },
  forced: { label: "Forced-pass-only Go", rules: { ...twoSeats, forcedPassOnly: true } },
  "two-ply": twoColorGo("Two-ply Go", twoPly),
  "alt-two-ply": twoColorGo("Alt Two-ply Go", altTwoPly),
  "asymmetric-two-ply": {
    label: "Asymmetric Two-ply Go",
    rules: { ...twoSeats, turns: [second, first, second] },
  },
  "asymmetric-friendly": {
    label: "Asymmetric Friendly Go",
    rules: { ...twoSeats, turns: [{ ...first, friendly: [1] }, second] },
  },
  three: { label: "Three-player Go", rules: { ...threeSeats, komi: [0, 3, 6] } },
  "three-forced": { label: "Three-player Forced-pass Go", rules: { ...threeSeats, forcedPassOnly: true } },
  "three-protected": {
    label: "Three-player Protected Go",
    rules: { ...threeSeats, turns: threeSeats.turns.map(turn => ({ ...turn, protected: turn.stones })) },
  },
  four: fourColors,
  "four-two-ply": fourColorGo("Four-color Two-ply Go", twoPly),
  "four-alt-two-ply": fourColorGo("Four-color Alt Two-ply Go", altTwoPly),
  "four-protected": {
    label: "Four-color Protected Go",
    owners: fourColors.owners,
    rules: {
      ...fourColors.rules,
      turns: fourColors.rules.turns.map((turn, index, turns) => ({
        ...turn, protected: [...turns.at(index - 1)!.stones, ...turn.stones],
      })),
    },
  },
  "free-color": { label: "Free-color Go", rules: freeColor },
  "three-free-color": { label: "Three-player Free-color Go", rules: offerAllColors(threeSeats) },
  "limited-color": { label: "Limited-color Go", rules: { ...freeColor, globalLimits: [2, null] } },
  "sabotago-3": sabotago(3),
  "sabotago-10": sabotago(10),
  friend: {
    label: "3 Friend Go",
    rules: { ...coin, turns: coin.turns.map(turn => ({ ...turn, friendly: [3] })) },
  },
  coin: { label: "3 Coin Go", rules: coin },
};
