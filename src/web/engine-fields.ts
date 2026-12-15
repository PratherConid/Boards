import { defaultEngine, localVisitLimit, onlineVisitLimit, readEngine } from "../ai/protocol.js";
import { label } from "./dom.js";

export function engineFields(info: { trainedModel?: string }, prefix: string, online = false, settings = defaultEngine(info)) {
  const fields = label("div", "", "engine-fields");
  const evaluator = label("label", "Evaluator");
  const model = document.createElement("select");
  model.id = prefix + "-model";
  model.append(new Option("Heuristic", "heuristic"));
  if (info.trainedModel) {
    model.append(new Option("Neural", "neural"));
    model.title = info.trainedModel;
  }
  model.value = settings.model;
  evaluator.append(model);
  evaluator.hidden = !info.trainedModel;
  const budget = label("label", "Visits per move");
  const visits = document.createElement("input");
  const limit = online ? onlineVisitLimit : localVisitLimit;
  visits.id = prefix + "-visits";
  visits.type = "number";
  visits.min = "1";
  visits.max = String(limit);
  visits.value = String(settings.visits);
  visits.required = true;
  budget.append(visits);
  fields.append(evaluator, budget);
  return {
    fields,
    show(enabled: boolean) {
      fields.hidden = model.disabled = visits.disabled = !enabled;
    },
    read(override?: number) {
      return readEngine({ model: model.value, visits: override ?? visits.valueAsNumber }, info, limit);
    },
  };
}
