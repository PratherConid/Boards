import { readCheckpoint } from "../ai/checkpoint.js";
import { checkpointLabel, type Checkpoint } from "../ai/evaluators.js";
import type { OpenGame } from "../games/catalog.js";
import { button, label } from "./dom.js";

/** The picker stages a set of private files until the user submits the form. */
export function checkpointPicker(prefix: string, game: OpenGame["info"], current: readonly Checkpoint[] = [],
  changed: (files: readonly Checkpoint[]) => void) {
  const fields = label("div", "", "checkpoint-picker");
  const caption = label("label", "Browser checkpoints (optional)");
  const file = document.createElement("input");
  file.type = "file";
  file.multiple = true;
  file.accept = ".onnx";
  file.id = prefix + "-model-file";
  caption.append(file);
  const status = label("p", "", "panel-note");
  status.id = prefix + "-model-name";
  const remove = button("Remove checkpoints", () => {
    file.value = "";
    stage(Promise.resolve([]));
  });
  remove.id = prefix + "-remove-model";
  fields.append(caption, status, remove);

  let pending: Promise<readonly Checkpoint[]> = Promise.resolve(current);
  let shown = current;
  function describe() {
    status.textContent = shown.map(file => {
      const fits = game.evaluators.some(e => e.key && file.keys.includes(e.key));
      return checkpointLabel(file) + (fits ? "" : " (doesn’t match these rules or board program)");
    }).join(", ") || "Choose one or more ONNX files. They stay in this tab.";
  }
  function show(files: readonly Checkpoint[]) {
    shown = files;
    describe();
    remove.hidden = !files.length;
    changed(files);
  }
  function stage(next: Promise<readonly Checkpoint[]>) {
    pending = next;
    status.textContent = "Checking files…";
    remove.hidden = false;
    void next.then(files => {
      if (pending === next && fields.isConnected) show(files);
    }, error => {
      if (pending === next) status.textContent = (error as Error).message;
    });
  }
  file.onchange = () => {
    const files = Array.from(file.files ?? []);
    stage((async () => {
      const selected = new Map<string, Checkpoint>();
      for (const item of files) {
        const checkpoint = readCheckpoint(new Uint8Array(await item.arrayBuffer()), item.name);
        if (checkpoint.game !== game.id) throw new Error(`This model is for ${checkpoint.game}.`);
        if (selected.has(checkpoint.id)) throw new Error("The same model was selected twice.");
        selected.set(checkpoint.id, checkpoint);
      }
      return [...selected.values()];
    })());
  };
  show(current);
  return {
    fields,
    setGame(next: OpenGame["info"]) { game = next; describe(); },
    async read() {
      const target = pending;
      const selected = await target;
      if (target !== pending) throw new Error("Checkpoint selection changed. Apply your choices again.");
      return selected;
    },
  };
}
