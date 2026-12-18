import { availableEvaluators, checkpointLabel } from "../ai/evaluators.js";
import { defaultEvaluator, defaultVisits, mctsVisitLimit, readEngine } from "../ai/settings.js";
import type { AvailableEvaluator, EngineChoice, Selection } from "../ai/types.js";
import type { AlgorithmEditor, Field } from "./engine-fields.js";

export function mctsFields(field: Field, initial?: EngineChoice): AlgorithmEditor {
  const mcts = initial?.algorithm === "mcts" ? initial : undefined;
  const evaluator = field("Evaluator", "evaluator", document.createElement("select"));
  const checkpoint = field("Checkpoint", "checkpoint", document.createElement("select"));
  const visits = field("Visits per move", "visits", document.createElement("input"));
  visits.type = "number";
  visits.min = "1";
  visits.value = String(mcts?.visits ?? defaultVisits);
  visits.required = true;
  const temperature = field("Temperature", "temperature", document.createElement("input"));
  temperature.type = "number";
  temperature.min = "0";
  temperature.step = "any";
  temperature.value = String(mcts?.temperature ?? 0);
  temperature.required = true;
  temperature.title = "0 plays the top move. 1 samples in proportion to visits.";

  let host: EngineChoice["host"];
  let entries: readonly AvailableEvaluator[] = [];
  const selections = new Map<EngineChoice["host"], Selection>();
  if (mcts) selections.set(mcts.host, mcts);
  const selection = (): Selection => ({ evaluator: evaluator.value, checkpointId: checkpoint.value || undefined });
  const current = () => entries.find(e => e.id === evaluator.value);

  function updateControls() {
    checkpoint.disabled = evaluator.disabled || checkpoint.parentElement!.hidden;
    visits.disabled = temperature.disabled = evaluator.disabled;
  }

  function showModels(id?: string) {
    const entry = current();
    const files = entry?.checkpoints ?? [];
    checkpoint.parentElement!.hidden = !entry?.encoder;
    checkpoint.required = Boolean(entry?.encoder);
    checkpoint.replaceChildren(...files.map(file => new Option(checkpointLabel(file), file.id)));
    if (entry?.encoder && files.length !== 1) {
      checkpoint.prepend(new Option(files.length ? "Choose a model…" : "No compatible checkpoints", ""));
    }
    checkpoint.value = id && files.some(file => file.id === id) ? id : files.length === 1 ? files[0].id : "";
    updateControls();
  }

  evaluator.onchange = () => { showModels(); selections.set(host, selection()); };
  checkpoint.onchange = () => selections.set(host, selection());

  return {
    enable(enabled) {
      evaluator.disabled = !enabled;
      updateControls();
    },
    update(context) {
      const before = selection();
      host = context.host;
      entries = availableEvaluators(context.game, context.files);
      visits.max = String(mctsVisitLimit(host));
      const saved = selections.get(host);
      const selected = saved && entries.some(e => e.id === saved.evaluator) ? saved : undefined;
      evaluator.replaceChildren(...entries.map(e => new Option(e.label, e.id)));
      evaluator.value = selected?.evaluator ?? defaultEvaluator(context.game.evaluators);
      showModels(selected?.checkpointId);
      if (checkpoint.value) selections.set(host, selection());
      return before.evaluator !== evaluator.value || before.checkpointId !== selection().checkpointId
        || Boolean(checkpoint.value && context.serverChanged);
    },
    setTemperature(value) { temperature.value = String(value); },
    setVisits(value) { visits.value = String(value); },
    read() {
      return readEngine({
        algorithm: "mcts", ...selection(), visits: visits.valueAsNumber, temperature: temperature.valueAsNumber,
      }, host, entries);
    },
  };
}
