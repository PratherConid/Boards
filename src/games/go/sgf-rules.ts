import type { StandardGo } from "../../core/views.generated.js";
import { standardScoring, type ExternalScoring, type GoDefinition } from "./config.js";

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
  return { ...rules, scoring: standardScoring[scoring] };
}

export function sgfRuleName({ ko, suicide, scoring }: StandardGo): string | undefined {
  return profiles.find(({ rules }) => rules.koRule === ko
    && rules.scoring === scoring && rules.allowSuicide === suicide)?.name;
}
