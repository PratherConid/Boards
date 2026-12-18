import { readEngine } from "../ai/settings.js";
import type { EngineChoice, EngineOptions } from "../ai/types.js";
import { gtpVisitLimit } from "../games/go/gtp/settings.js";
import { label } from "./dom.js";
import type { AlgorithmEditor, Field } from "./engine-fields.js";
import { modelChoices, resourceChoices, visitsField } from "./engine-inputs.js";

export function gtpFields(field: Field, initial?: EngineChoice): AlgorithmEditor {
  const saved = initial?.algorithm === "gtp" ? initial : undefined;
  const engine = field("Engine", "engine", document.createElement("select"));
  const model = field("Model", "model", document.createElement("select"));
  const visits = visitsField(field, saved?.visits);
  engine.required = model.required = true;
  visits.max = String(gtpVisitLimit);
  const issue = label("p", "", "panel-note");
  visits.parentElement!.after(issue);
  let available: EngineOptions;
  let preferred = saved?.engineId;
  const selections = new Map<string, string>();
  if (saved) selections.set(saved.engineId, saved.modelId);

  function showModels() {
    const entry = available.gtp?.engines.find(item => item.id === engine.value);
    modelChoices(model, entry?.models ?? [], selections.get(engine.value), "No compatible models");
    model.parentElement!.hidden = !entry;
    model.disabled = engine.disabled || !entry;
    if (model.value) selections.set(engine.value, model.value);
  }
  engine.onchange = () => { preferred = engine.value; showModels(); };
  model.onchange = () => selections.set(engine.value, model.value);

  return {
    get engineId() { return engine.value; },
    enable(enabled) {
      visits.disabled = engine.disabled = !enabled;
      model.disabled = !enabled || model.parentElement!.hidden;
    },
    update(context) {
      const previousEngine = engine.value, previousModel = model.value;
      available = context.available;
      resourceChoices(engine, available.gtp?.engines ?? [], preferred, "Choose an engine…",
        available.gtp ? "No engines installed" : "Server unavailable");
      if (engine.value) preferred = engine.value;
      showModels();
      issue.textContent = available.gtp?.issue ?? "";
      issue.hidden = !issue.textContent;
      engine.setCustomValidity(issue.textContent);
      return engine.value !== previousEngine || model.value !== previousModel
        || Boolean(model.value && context.serverChanged);
    },
    setVisits(value) { visits.value = String(value); },
    read() {
      return readEngine({ algorithm: "gtp", engineId: engine.value, modelId: model.value,
        visits: visits.valueAsNumber }, "server", available);
    },
  };
}
