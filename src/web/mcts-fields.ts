import { availableEvaluators, checkpointLabel } from "../ai/evaluators.js";
import { defaultVisits, mctsVisitLimit, preferred, readEngine, supports } from "../ai/settings.js";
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
  const direct = () => Boolean(current()?.direct);

  function enable(enabled: boolean) {
    evaluator.disabled = !enabled;
    checkpoint.disabled = !enabled || checkpoint.parentElement!.hidden;
    const bypass = direct();
    for (const control of [visits, temperature]) {
      control.parentElement!.hidden = bypass;
      control.disabled = !enabled || bypass;
    }
  }

  function showModels(id?: string) {
    const files = current()?.checkpoints ?? [];
    checkpoint.replaceChildren(...files.map(file => new Option(checkpointLabel(file), file.id)));
    if (files.length > 1) checkpoint.prepend(new Option("Choose a model…", ""));
    checkpoint.required = files.length > 1;
    checkpoint.value = id && files.some(file => file.id === id) ? id : files.length === 1 ? files[0].id : "";
    checkpoint.parentElement!.hidden = !files.length;
  }

  evaluator.onchange = () => { showModels(); selections.set(host, selection()); };
  checkpoint.onchange = () => selections.set(host, selection());

  return {
    enable, direct,
    update(context) {
      const before = selection();
      host = context.host;
      entries = availableEvaluators(context.game, context.files);
      visits.max = String(mctsVisitLimit(host));
      const saved = selections.get(host);
      const selected = saved && supports(entries, saved) ? saved : preferred(entries);
      evaluator.replaceChildren(...entries.map(e => new Option(e.label, e.id)));
      evaluator.value = selected.evaluator;
      showModels(selected.checkpointId);
      return before.evaluator !== evaluator.value || before.checkpointId !== selection().checkpointId
        || Boolean(checkpoint.value && context.serverChanged);
    },
    setTemperature(value) { temperature.value = String(value); },
    setVisits(value) { visits.value = String(value); },
    read() {
      // A direct player ignores the hidden search controls.
      const search = direct() ? { visits: defaultVisits, temperature: 0 }
        : { visits: visits.valueAsNumber, temperature: temperature.valueAsNumber };
      return readEngine({ algorithm: "mcts", ...selection(), ...search }, host, entries);
    },
  };
}
