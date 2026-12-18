import { availableEvaluators, checkpointLabel, preferred, supports } from "../ai/evaluators.js";
import type { CheckpointInfo, EngineChoice, Selection } from "../ai/types.js";
import type { OpenGame } from "../games/catalog.js";
import { defaultVisits, localVisitLimit, onlineVisitLimit, readEngine } from "../ai/settings.js";
import { label } from "./dom.js";
import { discoverServer, serverInfo } from "./inference.js";

export function engineFields(prefix: string, game: OpenGame["info"], browserFiles: readonly CheckpointInfo[] = [],
  serverOnly = false, initial?: EngineChoice) {
  const fields = label("div", "", "engine-fields");
  function field<T extends HTMLInputElement | HTMLSelectElement>(title: string, name: string, control: T) {
    const row = label("label", title);
    control.id = prefix + "-" + name;
    row.append(control);
    fields.append(row);
    return control;
  }
  const host = field("Run AI on", "host", document.createElement("select"));
  if (!serverOnly) host.append(new Option("Browser", "browser"));
  host.append(new Option("Server", "server"));
  host.value = serverOnly ? "server" : initial?.host ?? "browser";
  host.disabled = serverOnly;
  const evaluator = field("Evaluator", "evaluator", document.createElement("select"));
  const checkpoint = field("Checkpoint", "checkpoint", document.createElement("select"));
  const visits = field("Visits per move", "visits", document.createElement("input"));
  visits.type = "number";
  visits.min = "1";
  visits.value = String(initial?.visits ?? defaultVisits);
  visits.required = true;
  const temperature = field("Temperature", "temperature", document.createElement("input"));
  temperature.type = "number";
  temperature.min = "0";
  temperature.step = "any";
  temperature.value = String(initial?.temperature ?? 0);
  temperature.required = true;
  temperature.title = "0 plays the top move. 1 samples in proportion to visits.";
  const note = label("p", "Server search sends this position’s setup, history and selections to the server.", "panel-note");
  fields.append(note);

  const remote = () => host.value === "server";
  const entries = () => availableEvaluators(game, remote() ? serverInfo()?.checkpoints[game.id] : browserFiles);
  const limit = () => remote() ? onlineVisitLimit : localVisitLimit;
  const selections = new Map<string, Selection>();
  if (initial) selections.set(initial.host, initial);
  const selection = (): Selection => ({ evaluator: evaluator.value, checkpointId: checkpoint.value || undefined });

  const direct = () => Boolean(game.evaluators.find(e => e.id === evaluator.value)?.direct);
  function updateFields(id?: string) {
    const sample = direct();
    visits.parentElement!.hidden = temperature.parentElement!.hidden = sample;
    visits.disabled = temperature.disabled = fields.hidden || sample;
    const files = entries().find(e => e.id === evaluator.value)?.checkpoints ?? [];
    checkpoint.replaceChildren(...files.map(file => new Option(checkpointLabel(file), file.id)));
    if (files.length > 1) checkpoint.prepend(new Option("Choose a model…", ""));
    checkpoint.required = files.length > 1;
    checkpoint.value = id && files.some(file => file.id === id) ? id : files.length === 1 ? files[0].id : "";
    checkpoint.parentElement!.hidden = !files.length;
    checkpoint.disabled = fields.hidden || !files.length;
  }

  function update() {
    note.hidden = serverOnly || !remote();
    visits.max = String(limit());
    const options = entries();
    const saved = selections.get(host.value);
    const selected = saved && supports(options, saved) ? saved : preferred(options);
    evaluator.replaceChildren(...options.map(e => new Option(e.label, e.id)));
    evaluator.value = selected.evaluator;
    updateFields(selected.checkpointId);
  }

  function refresh() {
    update();
    const version = serverInfo()?.version;
    if (remote()) void discoverServer().then(() => {
      if (!remote()) return;
      const before = selection();
      update();
      if (before.evaluator !== evaluator.value || before.checkpointId !== selection().checkpointId
        || (checkpoint.value && version !== serverInfo()?.version)) {
        fields.dispatchEvent(new Event("change", { bubbles: true }));
      }
    });
  }
  evaluator.onchange = () => { updateFields(); selections.set(host.value, selection()); };
  checkpoint.onchange = () => selections.set(host.value, selection());
  host.onchange = refresh;
  refresh();
  return {
    fields, temperature, visits, direct,
    setGame(next: OpenGame["info"]) { game = next; update(); },
    setFiles(files: readonly CheckpointInfo[] = []) { browserFiles = files; update(); },
    show(enabled: boolean) {
      fields.hidden = evaluator.disabled = !enabled;
      visits.disabled = temperature.disabled = !enabled || direct();
      checkpoint.disabled = !enabled || checkpoint.parentElement!.hidden;
      host.disabled = !enabled || serverOnly;
    },
    read(): EngineChoice {
      // Direct players ignore search settings. Reopening the seat editor uses
      // these values if the player switches back to a search evaluator.
      const search = direct() ? { visits: defaultVisits, temperature: 0 }
        : { visits: visits.valueAsNumber, temperature: temperature.valueAsNumber };
      const settings = readEngine({ ...selection(), ...search }, entries(), limit());
      return { ...settings, host: remote() ? "server" : "browser" };
    },
  };
}
