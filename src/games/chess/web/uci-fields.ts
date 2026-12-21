import type { EngineChoice } from "../../../ai/types.js";
import type { Field } from "../../../web/engine-fields.js";
import { configureInteger, integerField } from "../../../web/engine-inputs.js";
import { externalFields } from "../../../web/external-fields.js";
import { activeUciSettings, uciLimits, type UciEngineInfo, type UciSettings } from "../uci/settings.js";

export function uciFields(field: Field, initial?: EngineChoice) {
  const saved = initial?.algorithm === "uci" ? initial : undefined;
  return externalFields("uci", field, saved, () => {
    const limit = field("Search limit", "limit", document.createElement("select"));
    for (const [id, { label }] of Object.entries(uciLimits)) limit.append(new Option(label, id));
    let unit = saved?.limit ?? "movetime";
    limit.value = unit;
    const budget = integerField(field, "Per move", "budget", uciLimits[unit], saved?.budget);
    const budgets = new Map<string, number>();
    limit.onchange = () => {
      if (budget.validity.valid) budgets.set(unit, budget.valueAsNumber);
      unit = limit.value as UciSettings["limit"];
      configureInteger(budget, uciLimits[unit], budgets.get(unit));
    };
    const skillLevel = field("Skill Level", "skill-level", document.createElement("input"));
    const multiPv = field("Analysis lines", "multi-pv", document.createElement("input"));
    const drafts = new Map<string, Pick<UciSettings, "skillLevel" | "multiPv">>();
    if (saved) drafts.set(saved.engineId, saved);
    let active: UciEngineInfo | undefined;
    function options(engine?: UciEngineInfo) {
      const enabled = activeUciSettings(engine);
      return {
        ...(enabled.skillLevel && { skillLevel: skillLevel.valueAsNumber }),
        ...(enabled.multiPv && { multiPv: multiPv.valueAsNumber }),
      };
    }
    return {
      controls: { limit, budget, skillLevel, multiPv },
      configure(engine) {
        if (active === engine) return;
        if (active) drafts.set(active.id, options(active));
        active = engine;
        if (!engine) return;
        const prior = drafts.get(engine.id);
        const caps = engine.capabilities;
        if (caps.skillLevel) configureInteger(skillLevel, caps.skillLevel, prior?.skillLevel);
        if (caps.multiPv) configureInteger(multiPv, caps.multiPv, prior?.multiPv);
      },
      select(program, engine) {
        return { algorithm: "uci", ...program, limit: unit, budget: budget.valueAsNumber, ...options(engine) };
      },
    };
  });
}
