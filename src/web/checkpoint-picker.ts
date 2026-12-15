import { readCheckpoint } from "../ai/checkpoint.js";
import type { GameConfig } from "../games/catalog.js";
import { button, label } from "./dom.js";
import type { LocalAI } from "./match-access.js";

/** Both setup and the active game stage changes until the form is submitted. */
export function checkpointPicker(prefix: string, current: LocalAI["checkpoint"], changed: (available: boolean) => void) {
  const fields = label("div", "", "checkpoint-picker");
  const caption = label("label", "Browser model (optional)");
  const file = document.createElement("input");
  file.type = "file";
  file.accept = "application/json,.json";
  file.id = prefix + "-model-file";
  caption.append(file);
  const status = label("p", "", "panel-note");
  status.id = prefix + "-model-name";
  const remove = button("Remove model", () => {
    file.value = "";
    current = undefined;
    update();
  });
  remove.id = prefix + "-remove-model";
  fields.append(caption, status, remove);

  function update() {
    const name = file.files?.[0]?.name ?? current?.name;
    status.textContent = name ?? "The browser uses the heuristic until you choose a file. Model files stay in this tab.";
    remove.hidden = !name;
    changed(Boolean(name));
  }
  file.onchange = update;
  update();
  return {
    fields,
    async read(config: GameConfig) {
      const pending = file.files?.[0];
      if (!pending) return current;
      return { name: pending.name, weights: readCheckpoint(await pending.text(), config) };
    },
  };
}
