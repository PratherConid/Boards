import { defaultVisits } from "../ai/settings.js";
import type { Field } from "./engine-fields.js";

export function visitsField(field: Field, initial = defaultVisits) {
  const visits = field("Visits per move", "visits", document.createElement("input"));
  visits.type = "number";
  visits.min = "1";
  visits.value = String(initial);
  visits.required = true;
  return visits;
}

type Resource = { readonly id: string; readonly name: string };

/** Only auto-select a sole entry if it does not replace a saved identity. */
export function resourceChoices(control: HTMLSelectElement, entries: readonly Resource[],
  selected: string | undefined, prompt: string, empty: string) {
  const known = entries.find(item => item.id === selected);
  control.replaceChildren(...entries.map(item => new Option(item.name, item.id)));
  if (entries.length !== 1 || (selected && !known)) {
    control.prepend(new Option(entries.length ? prompt : empty, ""));
  }
  control.value = known?.id ?? control.options[0].value;
}

export function modelChoices(control: HTMLSelectElement, files: readonly Resource[], selected: string | undefined, empty: string) {
  const entries = files.map(({ id, name }) => ({ id, name: name + " · " + id.slice(0, 8) }));
  resourceChoices(control, entries, selected, "Choose a model…", empty);
}
