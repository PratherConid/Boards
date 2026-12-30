import { defaultVisits } from "../ai/settings.js";
import type { Field } from "./engine-fields.js";

type IntegerRange = { min: number; max?: number; default: number };

export function configureInteger(input: HTMLInputElement, range: IntegerRange, initial?: number) {
  input.type = "number";
  input.min = String(range.min);
  input.max = range.max === undefined ? "" : String(range.max);
  input.value = String(initial ?? range.default);
  input.required = true;
}

export function integerField(field: Field, title: string, name: string, range: IntegerRange, initial?: number) {
  const input = field(title, name, document.createElement("input"));
  configureInteger(input, range, initial);
  return input;
}

export function visitsField(field: Field, title: string, initial?: number) {
  return integerField(field, title, "visits", { min: 1, default: defaultVisits }, initial);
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
