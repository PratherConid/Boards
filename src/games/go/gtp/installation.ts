import type { EngineProgram } from "../../../server/external-engines/program.js";
import type { Installation } from "../../../server/external-engines/registry.js";
import { resolveGtpCapabilities } from "./capabilities.js";
import { prepareGtpSearch } from "./commands.js";
import { Gtp } from "./protocol.js";
import { gtpSettingsIssue } from "./settings.js";

export function installGtp(program: EngineProgram, input: unknown): Installation<"gtp"> {
  const plan = resolveGtpCapabilities(input);
  const info = { ...program.info, capabilities: plan.capabilities };
  return {
    game: "go", algorithm: "gtp", info,
    task(turn, progress) {
      const issue = gtpSettingsIssue(info, turn.settings);
      if (issue) throw new Error(issue);
      const search = prepareGtpSearch(plan, turn, progress);
      const { algorithm, modelId } = turn.settings;
      return {
        key: JSON.stringify([turn.game, algorithm, info.id, modelId]),
        launch: () => program.launch(modelId),
        run: process => search(new Gtp(process)),
      };
    },
  };
}
