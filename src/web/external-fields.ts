import type { ExternalAlgorithms, ExternalId, ProgramSelection } from "../ai/external.js";
import { externalIssue } from "../ai/external-settings.js";
import { readEngine } from "../ai/settings.js";
import type { EngineOptions, EngineSettings } from "../ai/types.js";
import { label } from "./dom.js";
import type { AlgorithmEditor, Field } from "./engine-fields.js";
import { modelChoices, resourceChoices } from "./engine-inputs.js";

type Info<Id extends ExternalId> = ExternalAlgorithms[Id]["info"];
type Controls<Id extends ExternalId> = Record<Exclude<keyof ExternalAlgorithms[Id]["settings"], keyof ProgramSelection>,
  HTMLSelectElement | HTMLInputElement>;

interface ProtocolFields<Id extends ExternalId> {
  controls: Controls<Id>;
  select(program: ProgramSelection, engine?: Info<Id>): EngineSettings<Id>;
  configure?(engine?: Info<Id>): void;
  setVisits?(value: number): void;
}

/** The program picker owns discovery, resource identity and form state.
 * Each protocol controls which of its settings belong to the selection. */
export function externalFields<Id extends ExternalId>(id: Id, field: Field, saved: ProgramSelection | undefined,
  build: () => ProtocolFields<Id>): AlgorithmEditor {
  const engine = field("Engine", "engine", document.createElement("select"));
  const model = field("Model", "model", document.createElement("select"));
  engine.required = model.required = true;
  const editor = build();
  const controls: Record<string, HTMLInputElement | HTMLSelectElement> = { modelId: model, ...editor.controls };
  const issue = label("p", "", "panel-note");
  let available: EngineOptions;
  let preferred = saved?.engineId;
  const models = new Map<string, string>();
  if (saved?.modelId) models.set(saved.engineId, saved.modelId);
  let selected: Info<Id> | undefined;

  function selection() {
    return editor.select({ engineId: engine.value, ...(selected?.models && { modelId: model.value }) }, selected);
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
    issue.textContent = (engine.value ? externalIssue(settings, available) : available[id]?.issue) ?? "";
    issue.hidden = !issue.textContent;
    engine.setCustomValidity(issue.textContent);
  }

  function showEngine() {
    const entries: readonly Info<Id>[] = available[id]?.engines ?? [];
    selected = entries.find(item => item.id === engine.value);
    modelChoices(model, selected?.models ?? [], models.get(engine.value), "No compatible models");
    if (model.value) models.set(engine.value, model.value);
    editor.configure?.(selected);
    showSettings();
  }
  engine.onchange = () => { preferred = engine.value; showEngine(); };
  model.onchange = () => models.set(engine.value, model.value);
  for (const control of Object.values(controls)) {
    control.addEventListener("change", showSettings);
    if (control instanceof HTMLInputElement) control.addEventListener("input", showSettings);
  }

  return {
    get engineId() { return engine.value; },
    note: issue,
    enable, setVisits: editor.setVisits,
    update(context) {
      const previousEngine = engine.value, previousModel = model.value;
      available = context.available;
      const options = available[id];
      resourceChoices(engine, options?.engines ?? [], preferred, "Choose an engine…",
        options ? "No engines installed" : "Server unavailable");
      if (engine.value) preferred = engine.value;
      showEngine();
      return engine.value !== previousEngine || model.value !== previousModel
        || Boolean(engine.value && context.serverChanged);
    },
    read() { return readEngine(selection(), "server", available); },
  };
}
