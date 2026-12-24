import type { GoDefinition } from "./config.js";
import { externalScoring, scoringWeights, type ExternalScoring } from "./external-scoring.js";

type Rules = GoDefinition["rules"];
interface Profile {
  readonly name: string;
  readonly aliases: readonly string[];
  readonly rules: Pick<Rules, "koRule" | "allowSuicide"> & { readonly scoring: ExternalScoring };
}

const defaultProfile: Profile = {
  name: "Boards situational superko", aliases: ["AGA"],
  rules: { scoring: "area", koRule: "situational", allowSuicide: false },
};

// RU names describe the three rule choices Boards can exchange. Komi is
// always read from KM, independently of the profile.
const profiles: readonly Profile[] = [
  defaultProfile,
  {
    name: "Boards simple ko", aliases: [],
    rules: { scoring: "area", koRule: "simple", allowSuicide: false },
  },
  {
    name: "Japanese", aliases: ["Korean"],
    rules: { scoring: "territory", koRule: "simple", allowSuicide: false },
  },
  {
    name: "Chinese", aliases: [],
    rules: { scoring: "area", koRule: "positional", allowSuicide: false },
  },
  {
    name: "New Zealand", aliases: ["NZ", "NewZealand", "New-Zealand", "New_Zealand"],
    rules: { scoring: "area", koRule: "situational", allowSuicide: true },
  },
  {
    name: "Tromp-Taylor", aliases: ["Tromp Taylor", "TrompTaylor", "Tromp_Taylor"],
    rules: { scoring: "area", koRule: "positional", allowSuicide: true },
  },
];

function normalize(name: string) {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

function profileRules(value: string | undefined) {
  if (value === undefined) return defaultProfile.rules;
  const key = normalize(value);
  const profile = profiles.find(({ name, aliases }) => [name, ...aliases].some(alias => normalize(alias) === key));
  if (!profile) throw new Error(`Unrecognized SGF rules (RU) ${JSON.stringify(value)}.`);
  return profile.rules;
}

export function readSgfRules(value: string | undefined) {
  const { scoring, ...rules } = profileRules(value);
  return { ...rules, scoring: scoringWeights(scoring) };
}

export function sgfRuleName(rules: Rules): string | undefined {
  if (rules.seatCount !== 2 || rules.stones.length !== 2 || rules.turns.length !== 2 || rules.turns[0].player === rules.turns[1].player
      || rules.turns.some(turn => turn.stones.length !== 1 || turn.stones[0] !== turn.player + 1 || turn.friendly.length || turn.protected.length)
      || rules.forcedPassOnly || rules.maxPlies != null || rules.globalLimits.some(limit => limit !== null)
      || rules.playerLimits.some(row => row.some(limit => limit !== null))) return undefined;
  const scoring = externalScoring(rules.scoring);
  return profiles.find(({ rules: profile }) => profile.koRule === rules.koRule
    && profile.scoring === scoring && profile.allowSuicide === rules.allowSuicide)?.name;
}
