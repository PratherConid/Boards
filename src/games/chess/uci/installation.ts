import { operationIssue } from "../../../ai/capabilities.js";
import { programLaunch, type EngineProgram } from "../../../server/external-engines/program.js";
import type { Installation } from "../../../server/external-engines/registry.js";
import { resolveUciCapabilities } from "./capabilities.js";
import { initializeUci, searchUci } from "./protocol.js";
import { uciSettingsIssue } from "./settings.js";

export function installUci(program: EngineProgram, input: unknown): Installation<"uci"> {
  const capabilities = resolveUciCapabilities(input);
  const info = { ...program.info, capabilities };
  return {
    game: "chess", algorithm: "uci", info,
    task(turn, progress) {
      const issue = uciSettingsIssue(info, turn.settings, turn) ?? operationIssue(capabilities, turn.operation, []);
      if (issue) throw new Error(issue);
      return {
        ...programLaunch(program, turn),
        initialize: process => initializeUci(process, capabilities),
        run: process => searchUci(process, capabilities, turn, progress),
      };
    },
  };
}
