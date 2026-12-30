import { areaScoring, goStonePalette, standardGoOptions, standardScoring, type GoOptions } from "./config.js";

const standard = standardGoOptions();
const twoSeats: GoOptions = { ...standard, komi: [0, 0] };
const [first, second] = twoSeats.turns;
const threeSeats: GoOptions = {
  seatCount: 3,
  stones: goStonePalette.slice(0, 3),
  scoring: [0, 1, 2].map(seat => areaScoring(3, [seat])),
  turns: [first, second, { player: 2, stones: [3] }],
  komi: [0, 0, 0],
};
const fourColors: GoOptions = {
  ...twoSeats,
  stones: [...twoSeats.stones, goStonePalette[3], goStonePalette[4]],
  scoring: [...twoSeats.scoring, ...twoSeats.scoring],
  turns: [first, second, { player: 0, stones: [3] }, { player: 1, stones: [4] }],
};

function offerAllColors(base: GoOptions): GoOptions {
  const stones = base.stones.map((_, index) => index + 1);
  return { ...base, turns: base.turns.map(turn => ({ ...turn, stones })) };
}

function sabotago(limit: number) {
  return {
    label: `${limit} Sabotago`,
    rules: { ...offerAllColors(standard), playerLimits: [[null, limit], [limit, null]] },
  };
}

const freeColor = offerAllColors(twoSeats);
const coin: GoOptions = {
  ...twoSeats,
  stones: [...twoSeats.stones, "#b78233"],
  turns: twoSeats.turns.map(turn => ({ ...turn, stones: [...turn.stones, 3], protected: [3], friendly: [] })),
  playerLimits: [[null, null], [null, null], [3, 3]],
  scoring: [...twoSeats.scoring, areaScoring(twoSeats.seatCount, [])],
};

export const goRulePresets: Readonly<Record<string, { label: string; rules: GoOptions }>> = {
  standard: { label: "Go (area scoring)", rules: standard },
  territory: {
    label: "Go (territory scoring)",
    rules: { ...standard, komi: [0, 6.5], koRule: "simple", allowSuicide: false, scoring: standardScoring.territory },
  },
  forced: { label: "Forced-pass-only Go", rules: { ...twoSeats, forcedPassOnly: true } },
  "two-ply": { label: "Two-ply Go", rules: { ...twoSeats, turns: [first, second, second, first] } },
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
  four: { label: "Four-color Go", rules: fourColors },
  "four-protected": {
    label: "Four-color Protected Go",
    rules: {
      ...fourColors,
      turns: fourColors.turns.map((turn, index, turns) => ({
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
