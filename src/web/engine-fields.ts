import { algorithms, defaultAlgorithm } from "../ai/settings.js";
import type { AlgorithmId, CheckpointInfo, EngineChoice, EngineSettings } from "../ai/types.js";
import type { OpenGame } from "../games/catalog.js";
import { label } from "./dom.js";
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
  direct?(): boolean;
  setTemperature?(value: number): void;
  setVisits?(value: number): void;
}

const editors: Record<AlgorithmId, (field: Field, initial?: EngineChoice) => AlgorithmEditor> = {
  mcts: mctsFields,
};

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
  const algorithm = field("Algorithm", "algorithm", document.createElement("select"));
  for (const [id, { label }] of Object.entries(algorithms)) algorithm.append(new Option(label, id));
  algorithm.value = initial?.algorithm ?? defaultAlgorithm;
  const header = Array.from(fields.children);
  const note = label("p", "Server search sends this position’s setup, history and selections to the server.", "panel-note");
  const selectedHost = () => host.value === "server" ? "server" : "browser";
  let editor: AlgorithmEditor;
  const direct = () => editor.direct?.() ?? false;

  function enable() {
    const enabled = !fields.hidden;
    host.disabled = !enabled || serverOnly;
    const hideAlgorithm = algorithm.options.length === 1 && direct();
    algorithm.parentElement!.hidden = hideAlgorithm;
    algorithm.disabled = !enabled || hideAlgorithm;
    editor.enable(enabled);
  }

  function update(serverChanged = false) {
    const activeHost = selectedHost();
    const remote = activeHost === "server";
    note.hidden = serverOnly || !remote;
    const files = remote ? serverInfo()?.checkpoints[game.id] ?? [] : browserFiles;
    const changed = editor.update({ game, host: activeHost, files, serverChanged });
    enable();
    return changed;
  }

  function refresh() {
    update();
    const version = serverInfo()?.version;
    if (selectedHost() === "server") void discoverServer().then(() => {
      if (selectedHost() === "server" && update(version !== serverInfo()?.version)) {
        fields.dispatchEvent(new Event("change", { bubbles: true }));
      }
    });
  }

  function mount() {
    fields.replaceChildren(...header);
    editor = editors[algorithm.value as AlgorithmId](field, initial);
    fields.append(note);
    refresh();
  }

  host.onchange = refresh;
  algorithm.onchange = mount;
  fields.addEventListener("change", enable);
  mount();
  return {
    fields, direct,
    setGame(next: OpenGame["info"]) { game = next; update(); },
    setFiles(files: readonly CheckpointInfo[] = []) { browserFiles = files; update(); },
    show(enabled: boolean) { fields.hidden = !enabled; enable(); },
    setTemperature(value: number) {
      if (!editor.setTemperature) throw new Error("This algorithm does not use temperature.");
      editor.setTemperature(value);
      fields.dispatchEvent(new Event("change", { bubbles: true }));
    },
    setVisits(value: number) {
      if (!editor.setVisits) throw new Error("This algorithm does not use visits.");
      editor.setVisits(value);
    },
    read(): EngineChoice { return { ...editor.read(), host: selectedHost() }; },
  };
}
