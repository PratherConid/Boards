import type { BoardGraph } from "../core/board.js";
import type { GameConfig } from "../games/catalog.js";
import { inspectUciGame } from "../games/chess/uci/position.js";
import { describeUci, readUci, uciSettingsIssue } from "../games/chess/uci/settings.js";
import { inspectGtpGame } from "../games/go/gtp/compatibility.js";
import { describeGtp, gtpSettingsIssue, readGtp } from "../games/go/gtp/settings.js";
import type { Compatibility, ExternalAlgorithms, ExternalEngines, ExternalId, ExternalOptions, ProtocolOptions } from "./external.js";
import type { EngineHost, EngineSettings } from "./types.js";

type GameOf<Id extends ExternalId> = ExternalAlgorithms[Id]["turn"]["game"];
type Protocol<Id extends ExternalId> = {
  game: GameOf<Id>;
  inspect(config: Extract<GameConfig, { game: GameOf<Id> }>, board: BoardGraph): Compatibility<Id>;
  read(input: Record<string, unknown>): EngineSettings<Id>;
  issue(engine: ExternalAlgorithms[Id]["info"], settings: ExternalAlgorithms[Id]["settings"],
    position: ExternalAlgorithms[Id]["position"]): string | undefined;
  describe(settings: ExternalAlgorithms[Id]["settings"], engine?: ExternalAlgorithms[Id]["info"]): string;
};

/** Public protocol contracts. Installation and process code stays on the server. */
const protocols: { [Id in ExternalId]: Protocol<Id> } = {
  gtp: {
    game: "go", read: readGtp, issue: gtpSettingsIssue, describe: describeGtp,
    inspect(config, board) {
      const { position, error } = inspectGtpGame(config.rules, board);
      return position ? { position } : { issue: error };
    },
  },
  uci: { game: "chess", read: readUci, issue: uciSettingsIssue, describe: describeUci, inspect: inspectUciGame },
};

export function isExternalEngine(settings: EngineSettings): settings is EngineSettings<ExternalId> {
  return Object.hasOwn(protocols, settings.algorithm);
}

function matches<Game extends GameConfig["game"]>(config: GameConfig, game: Game): config is Extract<GameConfig, { game: Game }> {
  return config.game === game;
}

export function externalOptions(config: GameConfig, board: BoardGraph, engines: ExternalEngines): ExternalOptions {
  const result: ExternalOptions = {};
  function add<Id extends ExternalId>(id: Id) {
    const spec = protocols[id];
    if (!matches(config, spec.game)) return;
    const list: readonly ExternalAlgorithms[Id]["info"][] = engines[id] ?? [];
    const options: ProtocolOptions<Id> = { ...spec.inspect(config, board), engines: list };
    Object.assign(result, { [id]: options });
  }
  for (const id of Object.keys(protocols) as ExternalId[]) add(id);
  return result;
}

function installed<Id extends ExternalId>(id: Id, engines?: ExternalEngines, engineId?: string) {
  const list: readonly ExternalAlgorithms[Id]["info"][] | undefined = engines?.[id];
  return list?.find(item => item.id === engineId);
}

export function describeExternal<Id extends ExternalId>(settings: EngineSettings<Id>, engines?: ExternalEngines) {
  const id: Id = settings.algorithm;
  return protocols[id].describe(settings, installed(id, engines, settings.engineId));
}

export function externalIssue<Id extends ExternalId>(settings: EngineSettings<Id>, available: ExternalOptions) {
  const id: Id = settings.algorithm;
  const options: ProtocolOptions<Id> | undefined = available[id];
  const engine = options?.engines.find(item => item.id === settings.engineId);
  if (!engine || !options) return `The selected ${id.toUpperCase()} engine is unavailable.`;
  if (!options.position) return options.issue;
  return protocols[id].issue(engine, settings, options.position);
}

export function externalAlgorithm<Id extends ExternalId>(id: Id) {
  const protocol = protocols[id];
  const label = id.toUpperCase() + " Engines";
  return {
    label,
    available: (game: { id: string }, host: EngineHost) => game.id === protocol.game && host === "server",
    review(engines?: ExternalEngines, engineId?: string) {
      const caps = installed(id, engines, engineId)?.capabilities;
      return { preview: caps?.analysis ? "analysis" : "suggestion", draft: false, continuous: !!caps?.continuous } as const;
    },
    read(input: Record<string, unknown>, host: EngineHost, available?: ExternalOptions) {
      if (host !== "server") throw new Error(`${label} run on the server.`);
      if (available && !available[id]) throw new Error(`${label} are unavailable for this game.`);
      const settings = protocol.read(input);
      const issue = available && externalIssue(settings, available);
      if (issue) throw new Error(issue);
      return settings;
    },
  };
}
