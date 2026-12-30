import type { EngineChoice } from "../../../ai/types.js";
import type { Field } from "../../../web/engine-fields.js";
import { integerField, visitsField } from "../../../web/engine-inputs.js";
import { externalFields } from "../../../web/external-fields.js";
import { activeGtpSettings, gnuGoLevelRange, gnuGoMcGamesPerLevelRange, gtpVisitLimit } from "../gtp/settings.js";

export function gtpFields(field: Field, initial?: EngineChoice) {
  const saved = initial?.algorithm === "gtp" ? initial : undefined;
  return externalFields("gtp", field, saved, () => {
    const visits = visitsField(field, "Visits per move", saved?.visits);
    visits.max = String(gtpVisitLimit);
    const gnuGoLevel = integerField(field, "Level", "level", gnuGoLevelRange, saved?.gnuGoLevel);
    const gnuGoMonteCarlo = field("Monte Carlo", "monte-carlo", document.createElement("input"));
    gnuGoMonteCarlo.type = "checkbox";
    gnuGoMonteCarlo.checked = saved?.gnuGoMonteCarlo ?? false;
    gnuGoMonteCarlo.parentElement!.classList.add("choice");
    gnuGoMonteCarlo.parentElement!.prepend(gnuGoMonteCarlo);
    const gnuGoMcGamesPerLevel = integerField(field, "Monte Carlo per Level", "mc-games-per-level",
      gnuGoMcGamesPerLevelRange, saved?.gnuGoMcGamesPerLevel);
    gnuGoMcGamesPerLevel.title = "Number of Monte Carlo simulations per level.";
    return {
      controls: { visits, gnuGoLevel, gnuGoMonteCarlo, gnuGoMcGamesPerLevel },
      select(program, engine) {
        const active = activeGtpSettings(engine, { ...program, gnuGoMonteCarlo: gnuGoMonteCarlo.checked });
        return {
          algorithm: "gtp", ...program,
          ...(active.visits && { visits: visits.valueAsNumber }),
          ...(active.gnuGoLevel && { gnuGoLevel: gnuGoLevel.valueAsNumber }),
          ...(active.gnuGoMonteCarlo && { gnuGoMonteCarlo: gnuGoMonteCarlo.checked }),
          ...(active.gnuGoMcGamesPerLevel && { gnuGoMcGamesPerLevel: gnuGoMcGamesPerLevel.valueAsNumber }),
        };
      },
    };
  });
}
