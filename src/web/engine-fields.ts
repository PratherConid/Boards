import { algorithms, availableAlgorithms, defaultAlgorithm, readEngine } from "../ai/settings.js";
import type { AlgorithmId, CheckpointInfo, EngineChoice, EngineSettings } from "../ai/types.js";
import type { OpenGame } from "../games/catalog.js";
import { label } from "./dom.js";
import { browserModels } from "./browser-models.js";
import { discoverServer, serverInfo } from "./inference.js";
import { mctsFields } from "./mcts-fields.js";

export type Field = <T extends HTMLInputElement | HTMLSelectElement>(title: string, name: string, control: T) => T;

export interface AlgorithmEditor {
  /** Return true when discovery changes the selected settings or model. */
  update(context: {
    game: OpenGame["info"];
    host: EngineChoice["host"];
    files: readonly CheckpointInfo[];
    serverChanged: boolean;
  }): boolean;
  enable(enabled: boolean): void;
  read(): EngineSettings;
  setTemperature?(value: number): void;
  setVisits?(value: number): void;
}

const editors: Record<AlgorithmId, ((field: Field, initial?: EngineChoice) => AlgorithmEditor) | null> = {
  mcts: mctsFields,
  random: null,
  "random-no-eye-fill": null,
};

export function engineFields(prefix: string, game: OpenGame["info"], serverOnly = false, initial?: EngineChoice) {
  const fields = label("div", "", "engine-fields");
  function fieldsIn(parent: HTMLElement): Field {
    return (title, name, control) => {
      const row = label("label", title);
      control.id = prefix + "-" + name;
      row.append(control);
      parent.append(row);
      return control;
    };
  }
  const field = fieldsIn(fields);
  const host = field("Run AI on", "host", document.createElement("select"));
  if (!serverOnly) host.append(new Option("Browser", "browser"));
  host.append(new Option("Server", "server"));
  host.value = serverOnly ? "server" : initial?.host ?? "browser";
  const algorithm = field("Algorithm", "algorithm", document.createElement("select"));
  for (const id of availableAlgorithms(game)) algorithm.append(new Option(algorithms[id].label, id));
  algorithm.value = initial?.algorithm ?? defaultAlgorithm;
  const options = label("div", "", "algorithm-options");
  options.id = prefix + "-algorithm-options";
  options.setAttribute("role", "group");
  algorithm.setAttribute("aria-controls", options.id);
  const note = label("p", "Server search sends this position’s setup, history and selections to the server.", "panel-note");
  fields.append(options, note);
  const selectedHost = () => host.value === "server" ? "server" : "browser";
  let editor: AlgorithmEditor | undefined;
  const sampling = () => game.samplers.includes(algorithm.value);

  function enable() {
    const enabled = !fields.hidden;
    host.disabled = !enabled || serverOnly;
    algorithm.disabled = !enabled;
    editor?.enable(enabled);
  }

  function update(serverChanged = false) {
    const activeHost = selectedHost();
    const remote = activeHost === "server";
    note.hidden = serverOnly || !remote;
    const files = (remote ? serverInfo()?.checkpoints[game.id] : browserModels.get(game.id)) ?? [];
    const changed = editor?.update({ game, host: activeHost, files, serverChanged }) ?? false;
    enable();
    return changed;
  }

  function refresh() {
    update();
    const version = serverInfo()?.version;
    if (editor && selectedHost() === "server") void discoverServer().then(() => {
      if (selectedHost() === "server" && update(version !== serverInfo()?.version)) {
        fields.dispatchEvent(new Event("change", { bubbles: true }));
      }
    });
  }

  function mount() {
    const id = algorithm.value as AlgorithmId;
    options.replaceChildren();
    options.setAttribute("aria-label", algorithms[id].label + " settings");
    editor = editors[id]?.(fieldsIn(options), initial);
    options.hidden = !editor;
    refresh();
  }

  host.onchange = refresh;
  algorithm.onchange = mount;
  mount();
  return {
    fields, sampling,
    setGame(next: OpenGame["info"]) { game = next; update(); },
    refreshBrowserModels() { return selectedHost() === "browser" && update(); },
    show(enabled: boolean) { fields.hidden = !enabled; enable(); },
    setTemperature(value: number) {
      if (!editor?.setTemperature) throw new Error("This algorithm does not use temperature.");
      editor.setTemperature(value);
      fields.dispatchEvent(new Event("change", { bubbles: true }));
    },
    setVisits(value: number) {
      if (!editor?.setVisits) throw new Error("This algorithm does not use visits.");
      editor.setVisits(value);
    },
    read(): EngineChoice {
      const host = selectedHost();
      const settings = editor?.read() ?? readEngine({ algorithm: algorithm.value }, host);
      return { ...settings, host };
    },
  };
}
