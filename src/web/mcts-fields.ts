import { defaultEvaluator, mctsVisitLimit } from "../ai/settings.js";
import { puctKeys, puctLabels, puctModes } from "../ai/puct.js";
import type { AvailableEvaluator, EngineChoice, Selection } from "../ai/types.js";
import { playPuct, type Puct } from "../core/views.generated.js";
import type { OpenGame } from "../games/catalog.js";
import { scoreCenterFields } from "../games/go/web/score-center.js";
import type { AlgorithmEditor, Field } from "./engine-fields.js";
import { modelChoices, visitsField } from "./engine-inputs.js";

function puctFields(field: Field, saved?: Puct) {
  const mode = field("PUCT mode", "puct-mode", document.createElement("select"));
  mode.replaceChildren(...Object.entries(puctModes).map(([id, label]) => new Option(label, id)));
  mode.value = saved?.mode ?? playPuct.mode;
  mode.title = "Flat compares consecutive decisions by the same player together. Sequential compares one action at a time.";
  const controls = puctKeys.map(key => {
    const input = field(puctLabels[key], "puct-" + key, document.createElement("input"));
    input.type = "number";
    input.min = "0";
    input.step = "any";
    input.placeholder = String(playPuct[key]);
    input.title = "Clear to use the default (" + input.placeholder + ").";
    if (saved && saved[key] !== playPuct[key]) input.value = String(saved[key]);
    return { key, input };
  });
  return {
    enable(enabled: boolean) {
      mode.disabled = !enabled;
      for (const { input } of controls) input.disabled = !enabled;
    },
    selection(): Puct {
      const values = { ...playPuct, mode: mode.value as Puct["mode"] };
      for (const { key, input } of controls) {
        if (input.value || input.validity.badInput) values[key] = input.valueAsNumber;
      }
      return values;
    },
  };
}

export function mctsFields(field: Field, initial: EngineChoice | undefined, game: OpenGame): AlgorithmEditor<"mcts"> {
  const mcts = initial?.algorithm === "mcts" ? initial : undefined;
  const evaluator = field("Evaluator", "evaluator", document.createElement("select"));
  const checkpoint = field("Checkpoint", "checkpoint", document.createElement("select"));
  const visits = visitsField(field, "Visits per action", mcts?.visits);
  const temperature = field("Temperature", "temperature", document.createElement("input"));
  temperature.type = "number";
  temperature.min = "0";
  temperature.step = "any";
  temperature.value = String(mcts?.temperature ?? 0);
  temperature.required = true;
  temperature.title = "0 plays the top move. 1 samples in proportion to visits.";
  const center = game.info.searchControl === "scoreCenter"
    ? scoreCenterFields(field.section("Score center"), mcts?.search?.utility) : undefined;
  const puct = puctFields(field.section("PUCT settings"), mcts?.search?.puct);

  let host: EngineChoice["host"];
  let entries: readonly AvailableEvaluator[] = [];
  const selections = new Map<EngineChoice["host"], Selection>();
  if (mcts) selections.set(mcts.host, mcts);
  const selection = (): Selection => ({ evaluator: evaluator.value, checkpointId: checkpoint.value || undefined });
  const current = () => entries.find(e => e.id === evaluator.value);

  function updateControls() {
    checkpoint.disabled = evaluator.disabled || checkpoint.parentElement!.hidden;
    visits.disabled = temperature.disabled = evaluator.disabled;
    puct.enable(!evaluator.disabled);
    center?.enable(!evaluator.disabled);
  }

  function showModels(id?: string) {
    const entry = current();
    const files = entry?.checkpoints ?? [];
    checkpoint.parentElement!.hidden = !entry?.encoder;
    checkpoint.required = Boolean(entry?.encoder);
    if (entry?.encoder) modelChoices(checkpoint, files, id, "No compatible checkpoints");
    else checkpoint.replaceChildren();
    updateControls();
  }

  evaluator.onchange = () => { showModels(); selections.set(host, selection()); };
  checkpoint.onchange = () => selections.set(host, selection());

  return {
    controls: { visits, temperature },
    enable(enabled) {
      evaluator.disabled = !enabled;
      updateControls();
    },
    update(context) {
      const before = selection();
      host = context.host;
      entries = context.available.evaluators;
      visits.max = String(mctsVisitLimit(host));
      const saved = selections.get(host);
      const selected = saved && entries.some(e => e.id === saved.evaluator) ? saved : undefined;
      evaluator.replaceChildren(...entries.map(e => new Option(e.label, e.id)));
      evaluator.value = selected?.evaluator ?? defaultEvaluator(entries);
      showModels(selected?.checkpointId);
      if (checkpoint.value) selections.set(host, selection());
      return before.evaluator !== evaluator.value || before.checkpointId !== selection().checkpointId
        || Boolean(checkpoint.value && context.serverChanged);
    },
    selection: () => ({ algorithm: "mcts", ...selection(), visits: visits.valueAsNumber,
      temperature: temperature.valueAsNumber, search: { puct: puct.selection(), utility: center?.selection() } }),
  };
}
