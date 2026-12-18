import { algorithms, availableAlgorithms, defaultAlgorithm, readEngine } from "../ai/settings.js";
import { engineOptions, type EngineGame } from "../ai/options.js";
import type { AlgorithmId, EngineChoice, EngineOptions, EngineSettings } from "../ai/types.js";
import { label } from "./dom.js";
import { browserModels } from "./browser-models.js";
import { discoverServer, serverInfo } from "./inference.js";
import { mctsFields } from "./mcts-fields.js";
import { gtpFields } from "../games/go/web/gtp-fields.js";
import { uciFields } from "../games/chess/web/uci-fields.js";

export type Field = <T extends HTMLInputElement | HTMLSelectElement>(title: string, name: string, control: T) => T;

export interface AlgorithmEditor {
  readonly engineId?: string;
  readonly note?: HTMLElement;
  /** Return true when discovery changes the selected settings or model. */
  update(context: {
    host: EngineChoice["host"];
    available: EngineOptions;
    serverChanged: boolean;
  }): boolean;
  enable(enabled: boolean): void;
  read(): EngineSettings;
  setTemperature?(value: number): void;
  setVisits?(value: number): void;
}

const editors: Record<AlgorithmId, ((field: Field, initial?: EngineChoice) => AlgorithmEditor) | null> = {
  mcts: mctsFields,
  gtp: gtpFields,
  uci: uciFields,
  random: null,
  "random-no-eye-fill": null,
};

export function engineFields(prefix: string, definition: EngineGame, serverOnly = false, initial?: EngineChoice) {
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
  const options = label("div", "", "algorithm-options");
  options.id = prefix + "-algorithm-options";
  options.setAttribute("role", "group");
  algorithm.setAttribute("aria-controls", options.id);
  const note = label("p", "Server search sends this position’s setup, history and selections to the server.", "panel-note");
  fields.append(options, note);
  const selectedHost = () => host.value === "server" ? "server" : "browser";
  let editor: AlgorithmEditor | undefined;
  const selectedAlgorithm = () => algorithm.value as AlgorithmId;
  const selections = new Map<EngineChoice["host"], AlgorithmId>();
  if (initial) selections.set(initial.host, initial.algorithm);
  const forms = new Map<AlgorithmId, { rows: Element[]; editor: AlgorithmEditor }>();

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
    enable();
    if (!editor) return false;
    const id = definition.game.info.id;
    const server = remote ? serverInfo() : undefined;
    const files = remote ? server?.checkpoints[id] : browserModels.get(id);
    const available = engineOptions(definition, files, server ? server.engines[id] ?? {} : undefined);
    return editor.update({ available, host: activeHost, serverChanged });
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
    const id = selectedAlgorithm();
    const build = editors[id];
    if (build && !forms.has(id)) {
      const container = document.createElement("div");
      const editor = build(fieldsIn(container), initial);
      if (editor.note) container.append(editor.note);
      forms.set(id, { rows: Array.from(container.children), editor });
    }
    const form = forms.get(id);
    options.replaceChildren(...form?.rows ?? []);
    options.setAttribute("aria-label", algorithms[id].label + " settings");
    editor = form?.editor;
    options.hidden = !editor;
    refresh();
  }

  function chooseHost() {
    const available = availableAlgorithms(definition.game.info, selectedHost());
    const preferred = selections.get(selectedHost()) ?? selectedAlgorithm();
    algorithm.replaceChildren(...available.map(id => new Option(algorithms[id].label, id)));
    algorithm.value = available.includes(preferred) ? preferred : defaultAlgorithm;
    mount();
  }
  host.onchange = chooseHost;
  algorithm.onchange = () => { selections.set(selectedHost(), selectedAlgorithm()); mount(); };
  chooseHost();
  return {
    fields,
    review() {
      // Editing a visit budget or model must not hide the engine's controls.
      const engines = selectedHost() === "server" ? serverInfo()?.engines[definition.game.info.id] : undefined;
      return algorithms[selectedAlgorithm()].review(engines, editor?.engineId);
    },
    setGame(next: EngineGame) { definition = next; update(); },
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
