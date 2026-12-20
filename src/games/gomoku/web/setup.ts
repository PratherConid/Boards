import { gomokuRules, type GomokuVariant } from "../rules.js";
import { mountSetupFields, setting, type InstallGameSetup } from "../../../web/setup/fields.js";

const gomokuDefaults = gomokuRules().resolved;
const markup = `
  <label>Rules
    <select id="gomoku-variant">
      <option value="freestyle">Freestyle (target or longer)</option>
      <option value="exact">Exact length</option>
      <option value="swap2">Swap2 opening (exact length)</option>
    </select>
  </label>
  <label>Board width<input id="gomoku-size" type="number" min="1" required value="${gomokuDefaults.size}"></label>
  <label>Stones in a row to win
    <input id="gomoku-win-length" type="number" required min="1" step="1" value="${gomokuDefaults.winLength}">
  </label>
`;

export const installGomokuSetup: InstallGameSetup = (host, changed) => {
  const fields = mountSetupFields(host, markup);
  fields.querySelector("select")!.value = gomokuDefaults.variant;
  fields.addEventListener("change", () => changed());
  return {
    fields,
    read() {
      const variant = setting("gomoku-variant") as GomokuVariant;
      const size = Number(setting("gomoku-size"));
      const winLength = Number(setting("gomoku-win-length"));
      return {
        config: { game: "gomoku", variant, size, winLength },
        previewDetail: winLength > size ? "No winning line fits on this board" : undefined,
      };
    },
  };
};
