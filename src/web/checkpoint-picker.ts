import { checkpointReader } from "../ai/checkpoint.js";
import type { Checkpoint } from "../ai/evaluators.js";
import type { GameConfig } from "../games/catalog.js";
import { button, label } from "./dom.js";

/** The picker stages a set of private files until the user submits the form. */
export function checkpointPicker(prefix: string, config: GameConfig, current: readonly Checkpoint[] = [],
  changed: (files: readonly Checkpoint[]) => void) {
  const fields = label("div", "", "checkpoint-picker");
  const caption = label("label", "Browser checkpoints (optional)");
  const file = document.createElement("input");
  file.type = "file";
  file.multiple = true;
  file.accept = "application/json,.json";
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
  function show(files: readonly Checkpoint[]) {
    status.textContent = files.map(f => f.id + ".json").join(", ") || "Choose one or more files. They stay in this tab.";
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
      const read = checkpointReader(config);
      const selected = new Map<string, Checkpoint>();
      for (const item of files) {
        const checkpoint = read(await item.text(), item.name);
        if (selected.has(checkpoint.id)) throw new Error("Choose files with distinct checkpoint names.");
        selected.set(checkpoint.id, checkpoint);
      }
      return [...selected.values()];
    })());
  };
  show(current);
  return {
    fields,
    async read() {
      const target = pending;
      const selected = await target;
      if (target !== pending) throw new Error("Checkpoint selection changed. Apply your choices again.");
      return selected;
    },
  };
}
