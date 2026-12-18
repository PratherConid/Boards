import { programLaunch, type EngineProgram } from "../../../server/external-engines/program.js";
import type { Installation } from "../../../server/external-engines/registry.js";
import { resolveGtpCapabilities } from "./capabilities.js";
import { prepareGtpSearch } from "./commands.js";
import { Gtp } from "./protocol.js";
import { gtpSettingsIssue, type GtpSettings } from "./settings.js";

// Only validated settings with declared capabilities reach this point.
// Use the same arguments to start the process and to decide when to reuse it.
function launchOptions({ gnuGoLevel, gnuGoMonteCarlo, gnuGoMcGamesPerLevel }: GtpSettings) {
  const args: string[] = [];
  if (gnuGoLevel !== undefined) args.push("--level", String(gnuGoLevel));
  if (gnuGoMonteCarlo) args.push("--monte-carlo");
  if (gnuGoMcGamesPerLevel !== undefined) args.push("--mc-games-per-level", String(gnuGoMcGamesPerLevel));
  return args;
}

export function installGtp(program: EngineProgram, input: unknown): Installation<"gtp"> {
  const plan = resolveGtpCapabilities(input);
  const info = { ...program.info, capabilities: plan.capabilities };
  return {
    game: "go", algorithm: "gtp", info,
    task(turn, progress) {
      const issue = gtpSettingsIssue(info, turn.settings, turn);
      if (issue) throw new Error(issue);
      const search = prepareGtpSearch(plan, turn, progress);
      return {
        ...programLaunch(program, turn, launchOptions(turn.settings)),
        run: process => search(new Gtp(process)),
      };
    },
  };
}
