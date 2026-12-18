import { readLimits, type GtpLimits } from "./limits.js";

export const rootFields = ["visits", "winrate", "scoreLead", "scoreStdev"] as const;
const fields = [...rootFields, "prior", "pv", "ownership"] as const;
export type GtpField = typeof fields[number];

/** Only resolved features cross the server boundary. The protocol owns the
 * choice of commands, including the difference between play and review. */
export interface GtpCapabilities extends GtpLimits {
  readonly rectangular: boolean;
  readonly setup: boolean;
  readonly visits: boolean;
  readonly gnuGoLevel: boolean;
  readonly gnuGoMonteCarlo: boolean;
  readonly gnuGoMcGamesPerLevel: boolean;
  readonly analysis: boolean;
  readonly continuous: boolean;
  readonly evaluation: readonly GtpField[];
}

type MoveCommand = "genmove" | "kata-genmove_analyze" | "kata-search_analyze";
export type AnalysisCommand = Exclude<MoveCommand, "genmove"> | "kata-analyze";

export interface GtpPlan {
  readonly capabilities: GtpCapabilities;
  readonly setRules: boolean;
  readonly setTime: boolean;
  readonly search: {
    readonly play: MoveCommand;
    readonly review: MoveCommand;
    readonly continuous?: "kata-analyze";
  };
}

function names(value: unknown, key: string) {
  if (!Array.isArray(value) || value.some(name => typeof name !== "string" || !/^[A-Za-z0-9_-]+$/.test(name))) {
    throw new Error(`Expected an array of names in capabilities.${key}.`);
  }
  return new Set<string>(value);
}

const launchFeatures = ["gnu-go-level", "gnu-go-monte-carlo", "gnu-go-mc-games-per-level"] as const;

function readLaunchFeatures(data: Record<string, unknown>) {
  for (const key of launchFeatures) {
    if (data[key] !== undefined && typeof data[key] !== "boolean") {
      throw new Error(`Expected a boolean in capabilities.${key}.`);
    }
  }
  const gnuGoLevel = data["gnu-go-level"] === true;
  const gnuGoMonteCarlo = data["gnu-go-monte-carlo"] === true;
  const gnuGoMcGamesPerLevel = data["gnu-go-mc-games-per-level"] === true;
  if (gnuGoMcGamesPerLevel && !gnuGoMonteCarlo) throw new Error("gnu-go-mc-games-per-level requires gnu-go-monte-carlo.");
  return { gnuGoLevel, gnuGoMonteCarlo, gnuGoMcGamesPerLevel };
}

/** A manifest may include a complete list_commands response. Unknown commands
 * grant no behavior. Every command sent during replay must be declared too. */
export function resolveGtpCapabilities(input: unknown): GtpPlan {
  const keys = ["gtp_list_commands", "kata_set_params", "evaluation", "rules", "board_sizes", "komi", ...launchFeatures];
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some(key => !keys.includes(key))) {
    throw new Error("Invalid GTP capabilities.");
  }
  const data = input as Record<string, unknown>;
  const commands = names(data.gtp_list_commands, "gtp_list_commands");
  for (const command of ["protocol_version", "boardsize", "clear_board", "komi", "play"]) {
    if (!commands.has(command)) throw new Error(`GTP replay requires ${command}.`);
  }
  const { kata_set_params = [], evaluation: results = [] } = data;
  const params = names(kata_set_params, "kata_set_params");
  if (params.size && !commands.has("kata-set-param")) throw new Error("GTP parameters require kata-set-param.");
  if ([...params].some(name => name !== "maxVisits" && name !== "maxTime")) {
    throw new Error("Unknown GTP search parameter.");
  }
  const requested = names(results, "evaluation");
  const evaluation = fields.filter(name => requested.has(name));
  if (requested.size !== evaluation.length) throw new Error("Unknown GTP evaluation field.");

  // Either bounded analysis command returns a move. Every request replays
  // its position, so a command that advances the engine can also serve review.
  const first = (...choices: MoveCommand[]) => choices.find(name => commands.has(name));
  const play = evaluation.length
    ? first("kata-genmove_analyze", "genmove", "kata-search_analyze")
    : first("genmove", "kata-genmove_analyze", "kata-search_analyze");
  if (!play) throw new Error("Declare a GTP command that can return a move.");
  const review = evaluation.length ? first("kata-search_analyze", "kata-genmove_analyze") ?? play : play;
  const analysis = evaluation.length > 0 && review !== "genmove";
  const continuous = evaluation.length && commands.has("kata-analyze") ? "kata-analyze" : undefined;
  if (evaluation.length && !analysis && !continuous) throw new Error("GTP evaluation requires an analysis command.");

  const setRules = commands.has("kata-set-rules");
  const capabilities: GtpCapabilities = {
    ...readLimits(data, setRules),
    ...readLaunchFeatures(data),
    rectangular: commands.has("rectangular_boardsize"), setup: commands.has("set_position"),
    visits: params.has("maxVisits"), analysis, continuous: !!continuous, evaluation,
  };
  return { capabilities, setRules, setTime: params.has("maxTime"), search: { play, review, continuous } };
}
