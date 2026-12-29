import { algorithmCapabilities, algorithms, availableAlgorithms, defaultAlgorithm, readEngine } from "../ai/settings.js";
import { requireSetting, type AlgorithmSetting, type CommandSetting } from "../ai/capabilities.js";
import { engineOptions } from "../ai/options.js";
import type { OpenGame } from "../games/catalog.js";
import type { AlgorithmId, EngineChoice, EngineOptions, EngineSettings, ExternalEngines } from "../ai/types.js";
import { disclosure, label } from "./dom.js";
import { browserModels } from "./browser-models.js";
import { discoverServer, serverInfo } from "./inference.js";
import { mctsFields } from "./mcts-fields.js";
import { gtpFields } from "../games/go/web/gtp-fields.js";
import { uciFields } from "../games/chess/web/uci-fields.js";

export interface Field {
  <T extends HTMLInputElement | HTMLSelectElement>(title: string, name: string, control: T): T;
  section(title: string): Field;
}

export interface AlgorithmEditor<Id extends AlgorithmId = AlgorithmId> {
  readonly note?: HTMLElement;
  readonly controls: Partial<Record<AlgorithmSetting, HTMLInputElement | HTMLSelectElement>>;
  /** Return true when discovery changes the selected settings or model. */
  update(context: {
    host: EngineChoice["host"];
    available: EngineOptions;
    serverChanged: boolean;
  }): boolean;
  enable(enabled: boolean): void;
  selection(): EngineSettings<Id>;
}

const editors: Record<AlgorithmId, ((field: Field, initial: EngineChoice | undefined, game: OpenGame) => AlgorithmEditor) | null> = {
  mcts: mctsFields,
  gtp: gtpFields,
  uci: uciFields,
  random: null,
  "random-no-eye-fill": null,
};

export function engineFields(prefix: string, game: OpenGame, serverOnly = false, initial?: EngineChoice) {
  const fields = label("div", "", "engine-fields");
  function fieldsIn(parent: HTMLElement): Field {
    function add<T extends HTMLInputElement | HTMLSelectElement>(title: string, name: string, control: T) {
      const row = label("label", title);
      control.id = prefix + "-" + name;
      row.append(control);
      parent.append(row);
      return control;
    }
    add.section = (title: string) => {
      const body = label("div", "", "engine-fields");
      parent.append(disclosure(title, body));
      return fieldsIn(body);
    };
    return add;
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
  let available: EngineOptions | undefined;
  let engines: ExternalEngines | undefined;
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
    const id = game.info.id;
    const server = remote ? serverInfo() : undefined;
    const files = remote ? server?.checkpoints[id] : browserModels.get(id);
    engines = server ? server.engines[id] ?? {} : undefined;
    available = engineOptions(game, files, engines);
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
      const editor = build(fieldsIn(container), initial, game);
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
    const available = availableAlgorithms(game.info, selectedHost());
    const preferred = selections.get(selectedHost()) ?? selectedAlgorithm();
    algorithm.replaceChildren(...available.map(id => new Option(algorithms[id].label, id)));
    algorithm.value = available.includes(preferred) ? preferred : defaultAlgorithm;
    mount();
  }
  host.onchange = chooseHost;
  algorithm.onchange = () => { selections.set(selectedHost(), selectedAlgorithm()); mount(); };
  chooseHost();
  const capabilities = () => editor
    ? algorithmCapabilities(editor.selection(), engines) : algorithms[selectedAlgorithm()].capabilities();
  function commandControl(name: CommandSetting) {
    requireSetting(capabilities(), name);
    const control = editor?.controls[name];
    if (!control) throw new Error(`Missing AI control for ${name}.`);
    return control;
  }
  return {
    fields, capabilities,
    setGame(next: OpenGame) { game = next; update(); },
    refreshBrowserModels() { return selectedHost() === "browser" && update(); },
    show(enabled: boolean) { fields.hidden = !enabled; enable(); },
    setTemperature(value: number) {
      commandControl("temperature").value = String(value);
      fields.dispatchEvent(new Event("change", { bubbles: true }));
    },
    read(visits?: number): EngineChoice {
      const host = selectedHost();
      const budget = visits === undefined ? undefined : commandControl("visits");
      const input = editor?.selection() ?? { algorithm: selectedAlgorithm() };
      const settings = readEngine(budget ? { ...input, visits } : input, host, available);
      if (budget) budget.value = String(visits);
      return { ...settings, host };
    },
  };
}
