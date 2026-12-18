import { readEngine } from "../ai/settings.js";
import type { EngineChoice, EngineOptions } from "../ai/types.js";
import {
  gnuGoLevelRange, gnuGoMcGamesPerLevelRange, gtpSelectionIssue, gtpVisitLimit, type GtpSettings,
} from "../games/go/gtp/settings.js";
import { label } from "./dom.js";
import type { AlgorithmEditor, Field } from "./engine-fields.js";
import { integerField, modelChoices, resourceChoices, visitsField } from "./engine-inputs.js";

export function gtpFields(field: Field, initial?: EngineChoice): AlgorithmEditor {
  const saved = initial?.algorithm === "gtp" ? initial : undefined;
  const engine = field("Engine", "engine", document.createElement("select"));
  const model = field("Model", "model", document.createElement("select"));
  const visits = visitsField(field, saved?.visits);
  const gnuGoLevel = integerField(field, "Level", "level", gnuGoLevelRange, saved?.gnuGoLevel);
  const gnuGoMonteCarlo = field("Monte Carlo", "monte-carlo", document.createElement("input"));
  gnuGoMonteCarlo.type = "checkbox";
  gnuGoMonteCarlo.checked = saved?.gnuGoMonteCarlo ?? false;
  gnuGoMonteCarlo.parentElement!.classList.add("choice");
  gnuGoMonteCarlo.parentElement!.prepend(gnuGoMonteCarlo);
  const gnuGoMcGamesPerLevel = integerField(field, "Monte Carlo per Level", "mc-games-per-level",
    gnuGoMcGamesPerLevelRange, saved?.gnuGoMcGamesPerLevel);
  gnuGoMcGamesPerLevel.title = "Number of Monte Carlo simulations per level.";
  const controls = {
    modelId: model, visits, gnuGoLevel, gnuGoMonteCarlo, gnuGoMcGamesPerLevel,
  } satisfies Record<Exclude<keyof GtpSettings, "engineId">, HTMLSelectElement | HTMLInputElement>;
  engine.required = model.required = true;
  visits.max = String(gtpVisitLimit);
  const issue = label("p", "", "panel-note");
  gnuGoMcGamesPerLevel.parentElement!.after(issue);
  let available: EngineOptions;
  let preferred = saved?.engineId;
  const selections = new Map<string, string>();
  if (saved?.modelId) selections.set(saved.engineId, saved.modelId);
  const selected = () => available.gtp?.engines.find(item => item.id === engine.value);

  function selection(): GtpSettings {
    const entry = selected();
    const caps = entry?.capabilities;
    return {
      engineId: engine.value,
      ...(entry?.models && { modelId: model.value }),
      ...(caps?.visits && { visits: visits.valueAsNumber }),
      ...(caps?.gnuGoLevel && { gnuGoLevel: gnuGoLevel.valueAsNumber }),
      ...(caps?.gnuGoMonteCarlo && { gnuGoMonteCarlo: gnuGoMonteCarlo.checked }),
      ...(caps?.gnuGoMcGamesPerLevel && gnuGoMonteCarlo.checked
        && { gnuGoMcGamesPerLevel: gnuGoMcGamesPerLevel.valueAsNumber }),
    };
  }

  function enable(enabled: boolean) {
    engine.disabled = !enabled;
    for (const control of Object.values(controls)) control.disabled = !enabled || control.parentElement!.hidden;
  }

  function showSettings() {
    const settings = selection();
    for (const [key, control] of Object.entries(controls)) {
      control.parentElement!.hidden = !Object.hasOwn(settings, key);
    }
    enable(!engine.disabled);
    issue.textContent = (engine.value ? gtpSelectionIssue(available.gtp, settings) : available.gtp?.issue) ?? "";
    issue.hidden = !issue.textContent;
    engine.setCustomValidity(issue.textContent);
  }

  function showEngine() {
    modelChoices(model, selected()?.models ?? [], selections.get(engine.value), "No compatible models");
    if (model.value) selections.set(engine.value, model.value);
    showSettings();
  }
  engine.onchange = () => { preferred = engine.value; showEngine(); };
  model.onchange = () => { selections.set(engine.value, model.value); showSettings(); };
  gnuGoMonteCarlo.onchange = showSettings;

  return {
    get engineId() { return engine.value; },
    enable,
    update(context) {
      const previousEngine = engine.value, previousModel = model.value;
      available = context.available;
      resourceChoices(engine, available.gtp?.engines ?? [], preferred, "Choose an engine…",
        available.gtp ? "No engines installed" : "Server unavailable");
      if (engine.value) preferred = engine.value;
      showEngine();
      return engine.value !== previousEngine || model.value !== previousModel
        || Boolean(engine.value && context.serverChanged);
    },
    setVisits(value) {
      if (!selected()?.capabilities.visits) throw new Error("This engine has no visit setting.");
      visits.value = String(value);
    },
    read() { return readEngine({ algorithm: "gtp", ...selection() }, "server", available); },
  };
}
