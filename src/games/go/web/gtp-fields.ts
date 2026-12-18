import type { EngineChoice } from "../../../ai/types.js";
import type { Field } from "../../../web/engine-fields.js";
import { integerField, visitsField } from "../../../web/engine-inputs.js";
import { externalFields } from "../../../web/external-fields.js";
import { gnuGoLevelRange, gnuGoMcGamesPerLevelRange, gtpVisitLimit } from "../gtp/settings.js";

export function gtpFields(field: Field, initial?: EngineChoice) {
  const saved = initial?.algorithm === "gtp" ? initial : undefined;
  return externalFields("gtp", field, saved, () => {
    const visits = visitsField(field, saved?.visits);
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
        const caps = engine?.capabilities;
        return {
          algorithm: "gtp", ...program,
          ...(caps?.visits && { visits: visits.valueAsNumber }),
          ...(caps?.gnuGoLevel && { gnuGoLevel: gnuGoLevel.valueAsNumber }),
          ...(caps?.gnuGoMonteCarlo && { gnuGoMonteCarlo: gnuGoMonteCarlo.checked }),
          ...(caps?.gnuGoMcGamesPerLevel && gnuGoMonteCarlo.checked
            && { gnuGoMcGamesPerLevel: gnuGoMcGamesPerLevel.valueAsNumber }),
        };
      },
      setVisits(value) {
        if (visits.disabled) throw new Error("This engine has no visit setting.");
        visits.value = String(value);
      },
    };
  });
}
