import { defaultEngine, localVisitLimit, onlineVisitLimit, readEngine, type EngineChoice } from "../ai/protocol.js";
import { label } from "./dom.js";
import { discoverServer, serverInfo } from "./inference.js";

export function engineFields(prefix: string, game: string, browserModel: boolean, serverOnly = false, initial?: EngineChoice) {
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
  const model = field("Evaluator", "model", document.createElement("select"));
  model.append(new Option("Heuristic", "heuristic"));
  const neural = new Option("Neural", "neural");
  const visits = field("Visits per move", "visits", document.createElement("input"));
  visits.type = "number";
  visits.min = "1";
  visits.value = String((initial ?? defaultEngine()).visits);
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
  const available = () => remote() ? Boolean(serverInfo()?.neuralGames.includes(game)) : browserModel;
  const limit = () => remote() ? onlineVisitLimit : localVisitLimit;
  function update() {
    note.hidden = serverOnly || !remote();
    visits.max = String(limit());
    if (available()) {
      if (!neural.parentNode) {
        model.append(neural);
        model.value = "neural";
      }
    } else {
      neural.remove();
      model.value = "heuristic";
    }
  }
  function refresh() {
    update();
    const version = serverInfo()?.version;
    if (remote()) void discoverServer().then(() => {
      if (!remote()) return;
      const previous = model.value;
      update();
      if (previous !== model.value || (model.value === "neural" && version !== serverInfo()?.version)) {
        model.dispatchEvent(new Event("change", { bubbles: true }));
      }
    });
  }
  host.onchange = refresh;
  refresh();
  if (initial && available()) model.value = initial.model;
  return {
    fields, temperature, visits,
    setAvailable(next: boolean) { browserModel = next; update(); },
    show(enabled: boolean) {
      fields.hidden = model.disabled = visits.disabled = temperature.disabled = !enabled;
      host.disabled = !enabled || serverOnly;
    },
    read(): EngineChoice {
      const settings = readEngine({ model: model.value, visits: visits.valueAsNumber,
        temperature: temperature.valueAsNumber }, available(), limit());
      return { ...settings, host: remote() ? "server" : "browser" };
    },
  };
}
