/** The manifest lists available search commands, never command templates.
 * Other commands in a copy of GTP list_commands have no effect. The driver
 * owns the handshake, setup, replay and search limits for its engine type. */
const commands = ["genmove", "kata-genmove_analyze", "kata-search_analyze", "kata-analyze"] as const;
export const rootFields = ["visits", "winrate", "scoreLead", "scoreStdev"] as const;
const fields = [...rootFields, "prior", "pv", "ownership"] as const;

export type GtpCommand = typeof commands[number];
export type GtpField = typeof fields[number];

export interface GtpCapabilities {
  readonly gtp_list_commands: readonly GtpCommand[];
  readonly evaluation: readonly GtpField[];
}

export const basicGtp: GtpCapabilities = { gtp_list_commands: ["genmove"], evaluation: [] };

/** Discovery, the driver and the review controls share one interpretation. */
export function gtpOperations({ gtp_list_commands: supported, evaluation }: GtpCapabilities) {
  const first = (...commands: GtpCommand[]) => commands.find(command => supported.includes(command));
  // Both bounded analysis commands end with a play line. We replay the
  // entire position for each request, so either can serve as a substitute.
  const play = evaluation.length
    ? first("kata-genmove_analyze", "genmove", "kata-search_analyze")
    : first("genmove", "kata-genmove_analyze", "kata-search_analyze");
  const review = evaluation.length ? first("kata-search_analyze", "kata-genmove_analyze", "genmove") : play;
  return {
    play, review,
    analysis: review !== undefined && review !== "genmove" && evaluation.length > 0,
    continuous: supported.includes("kata-analyze") && evaluation.length > 0,
  } as const;
}

function names(value: unknown, key: string) {
  if (!Array.isArray(value) || value.some(name => typeof name !== "string" || !/^[A-Za-z0-9_-]+$/.test(name))) {
    throw new Error(`Expected an array of names in capabilities.${key}.`);
  }
  return new Set<string>(value);
}

export function readGtpCapabilities(input: unknown): GtpCapabilities {
  if (input === undefined) return basicGtp;
  if (!input || typeof input !== "object" || Array.isArray(input)
    || Object.keys(input).some(key => key !== "gtp_list_commands" && key !== "evaluation")) {
    throw new Error("Invalid GTP capabilities.");
  }
  const { gtp_list_commands, evaluation = [] } = input as Record<string, unknown>;
  const declared = names(gtp_list_commands, "gtp_list_commands");
  const requested = names(evaluation, "evaluation");
  const result = {
    gtp_list_commands: commands.filter(name => declared.has(name)),
    evaluation: fields.filter(name => requested.has(name)),
  };
  if (requested.size !== result.evaluation.length) throw new Error("Unknown GTP evaluation field.");
  const { play, analysis, continuous } = gtpOperations(result);
  if (!play) throw new Error("Declare a GTP command that can return a move.");
  if (requested.size && !analysis && !continuous) throw new Error("GTP evaluation requires an analysis command.");
  return result;
}
