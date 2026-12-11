import type { GomokuVariant } from "../../../games/gomoku/rules.js";
import { basicSetup, setting } from "../setup-fields.js";

const fields = `
  <label>Rules
    <select id="gomoku-variant">
      <option value="freestyle">Freestyle (at least five)</option>
      <option value="exact-five">Exactly five</option>
      <option value="swap2">Swap2 opening</option>
    </select>
  </label>
  <label>Board width<input id="gomoku-size" type="number" min="5" max="30" value="15"></label>
`;

export const installGomokuSetup = basicSetup(fields, () => ({
  game: "gomoku",
  variant: setting("gomoku-variant") as GomokuVariant,
  size: Number(setting("gomoku-size")),
}));
