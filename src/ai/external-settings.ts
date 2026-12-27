import type { GameMetadata } from "../core/views.generated.js";
import type { GameDefinition, GameId } from "../games/catalog.js";
import { inspectUciGame } from "../games/chess/uci/position.js";
import { activeUciSettings, describeUci, readUci, uciSettingsIssue } from "../games/chess/uci/settings.js";
import { inspectGtpGame } from "../games/go/gtp/compatibility.js";
import { activeGtpSettings, describeGtp, gtpSettingsIssue, readGtp } from "../games/go/gtp/settings.js";
import { wholeMoveIssue, type AlgorithmSetting } from "./capabilities.js";
import type { Compatibility, ExternalAlgorithms, ExternalEngines, ExternalId, ExternalOptions, ProtocolOptions } from "./external.js";
import type { EngineHost, EngineSettings } from "./types.js";

type GameOf<Id extends ExternalId> = ExternalAlgorithms[Id]["turn"]["game"];
type Protocol<Id extends ExternalId> = {
  game: GameOf<Id>;
  inspect(config: GameDefinition<GameOf<Id>>, metadata: GameMetadata): Compatibility<Id>;
  read(input: Record<string, unknown>): EngineSettings<Id>;
  active(engine?: ExternalAlgorithms[Id]["info"], selection?: ExternalAlgorithms[Id]["settings"]):
    Record<AlgorithmSetting<Id>, boolean>;
  issue(engine: ExternalAlgorithms[Id]["info"], settings: ExternalAlgorithms[Id]["settings"],
    position?: ExternalAlgorithms[Id]["position"]): string | undefined;
  describe(settings: ExternalAlgorithms[Id]["settings"], engine?: ExternalAlgorithms[Id]["info"]): string;
};

/** Public protocol contracts. Installation and process code stays on the server. */
const protocols: { [Id in ExternalId]: Protocol<Id> } = {
  gtp: {
    game: "go", read: readGtp, active: activeGtpSettings, issue: gtpSettingsIssue, describe: describeGtp,
    inspect(_config, metadata) {
      const { position, error } = inspectGtpGame(metadata);
      return position ? { position } : { issue: error };
    },
  },
  uci: { game: "chess", read: readUci, active: activeUciSettings, issue: uciSettingsIssue, describe: describeUci, inspect: inspectUciGame },
};

export function isExternalEngine(settings: EngineSettings): settings is EngineSettings<ExternalId> {
  return Object.hasOwn(protocols, settings.algorithm);
}

function matches<Game extends GameId>(config: GameDefinition, game: Game): config is GameDefinition<Game> {
  return config.game === game;
}

export function externalOptions(config: GameDefinition, metadata: GameMetadata, engines: ExternalEngines): ExternalOptions {
  const result: ExternalOptions = {};
  function add<Id extends ExternalId>(id: Id) {
    const spec = protocols[id];
    if (!matches(config, spec.game)) return;
    const list: readonly ExternalAlgorithms[Id]["info"][] = engines[id] ?? [];
    const options: ProtocolOptions<Id> = { ...spec.inspect(config, metadata), engines: list };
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

/** Check installation settings before replay. Once the host has a verified
 * position, the same protocol also checks its board and rule requirements. */
export function programSettingsIssue<Id extends ExternalId>(settings: EngineSettings<Id>,
  engines?: readonly ExternalAlgorithms[Id]["info"][], position?: ExternalAlgorithms[Id]["position"]) {
  const id: Id = settings.algorithm;
  const engine = engines?.find(item => item.id === settings.engineId);
  if (!engine) return `The selected ${id.toUpperCase()} engine is unavailable.`;
  return protocols[id].issue(engine, settings, position);
}

export function externalIssue<Id extends ExternalId>(settings: EngineSettings<Id>, available: ExternalOptions) {
  const id: Id = settings.algorithm;
  const options: ProtocolOptions<Id> | undefined = available[id];
  return options?.issue ?? programSettingsIssue(settings, options?.engines, options?.position);
}

export function externalAlgorithm<Id extends ExternalId>(id: Id) {
  const protocol = protocols[id];
  const label = id.toUpperCase() + " Engines";
  return {
    label,
    available: (game: { id: string }, host: EngineHost) => game.id === protocol.game && host === "server",
    capabilities(engines?: ExternalEngines, selection?: EngineSettings<Id>) {
      const engine = installed(id, engines, selection?.engineId);
      return {
        preview: engine?.capabilities.analysis ? "analysis" : "suggestion",
        draftIssue: wholeMoveIssue, continuous: !!engine?.capabilities.continuous,
        settings: protocol.active(engine, selection),
      } as const;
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
