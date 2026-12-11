import type { CheckersVariant } from "../../../games/checkers/rules.js";
import { basicSetup, setting } from "../setup-fields.js";

const fields = `
  <label>Rules
    <select id="checkers-variant">
      <option value="english">English checkers · 8×8</option>
      <option value="international">International draughts · 10×10</option>
    </select>
  </label>
`;

export const installCheckersSetup = basicSetup(fields, () => ({
  game: "checkers",
  variant: setting("checkers-variant") as CheckersVariant,
}));
