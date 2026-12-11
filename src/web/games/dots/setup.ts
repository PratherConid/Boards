import { basicSetup, setting } from "../setup-fields.js";

const fields = `
  <div class="rule-fields">
    <label>Columns of boxes<input id="dots-columns" type="number" min="1" max="12" value="4"></label>
    <label>Rows of boxes<input id="dots-rows" type="number" min="1" max="12" value="4"></label>
  </div>
  <p class="panel-note">Select two neighboring dots to draw a line. Close a box to play again.</p>
`;

export const installDotsSetup = basicSetup(fields, () => ({
  game: "dots",
  columns: Number(setting("dots-columns")),
  rows: Number(setting("dots-rows")),
}));
