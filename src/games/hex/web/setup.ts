import { element } from "../../../web/dom.js";
import { basicSetup, setting } from "../../../web/setup/fields.js";

const fields = `
  <label>Board width<input id="hex-size" type="number" min="3" max="19" value="11"></label>
  <label class="choice"><input id="hex-swap" type="checkbox" checked> Allow the second player to swap colors</label>
  <p class="panel-note">Connect the two red edges or the two blue edges.</p>
`;

export const installHexSetup = basicSetup(fields, () => ({
  game: "hex",
  size: Number(setting("hex-size")),
  swap: element<HTMLInputElement>("hex-swap").checked,
}));
