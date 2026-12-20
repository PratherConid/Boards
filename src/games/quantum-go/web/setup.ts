import { element } from "../../../web/dom.js";
import { installBoardConstructor } from "../../../web/setup/cleg-constructor.js";
import { mountSetupFields, setting, type InstallGameSetup } from "../../../web/setup/fields.js";
import { goBoardDefaults } from "../../go/config.js";
import { parseGroupSizes, quantumRules, type FailedPlacement, type Resolution, type ResolutionOrder } from "../rules.js";

const quantumDefaults = quantumRules().resolved;
const fields = `
  <label>Players<input id="quantum-players" type="number" min="2" max="4" value="${quantumDefaults.players}"></label>
  <label>Allowed group sizes
    <input id="quantum-group-sizes" type="text" required value="${quantumDefaults.groupSizes.join(", ")}"
      placeholder="1, 2, 3" aria-describedby="quantum-group-sizes-help">
  </label>
  <p id="quantum-group-sizes-help" class="panel-note">Separate sizes with commas. A single stone stays fixed
    and can trigger resolution of other groups.</p>
  <label>Group resolution
    <select id="quantum-resolution">
      <option value="owner">Owner chooses which stone stays</option>
      <option value="random">Uniform random choice</option>
    </select>
  </label>
  <label class="choice"><input id="quantum-same-color" type="checkbox" ${quantumDefaults.resolveSameColor ? "checked" : ""}>
    Resolve on same-color contact</label>
  <label class="choice"><input id="quantum-autocollapse" type="checkbox" ${quantumDefaults.touchAutocollapse ? "checked" : ""}>
    Touch autocollapse</label>
  <p class="panel-note">With autocollapse on, touching an existing stone on your first selection immediately
    plays a single stone. Later selections must avoid contact. The same-color setting applies to both.</p>
  <label>Resolution order
    <select id="quantum-order">
      <option value="opponents-first">Opponents first</option>
      <option value="mover-first">Placing player first</option>
    </select>
  </label>
  <label>On suicide or superko
    <select id="quantum-failure">
      <option value="restore">Restore the board and pass</option>
      <option value="keep">Keep earlier groups’ resolutions and pass</option>
      <option value="retry">Restore the board and retry</option>
    </select>
  </label>
  <p class="panel-note">Select empty intersections and choose Finish at an allowed size. Matching numbers mark a group.
    Only contact between separate placements counts.
    After a full round of passes, area scoring counts every stone, including unresolved ones.</p>
`;

export const installQuantumSetup: InstallGameSetup = (host, changed) => {
  const panel = mountSetupFields(host, fields);
  element<HTMLSelectElement>("quantum-resolution").value = quantumDefaults.resolution;
  element<HTMLSelectElement>("quantum-order").value = quantumDefaults.resolutionOrder;
  element<HTMLSelectElement>("quantum-failure").value = quantumDefaults.failedPlacement;
  for (const field of panel.querySelectorAll("input, select")) field.addEventListener("change", () => changed());
  const editor = installBoardConstructor(panel, { game: "quantum-go", ...goBoardDefaults }, changed);
  return {
    fields: panel,
    previewAfter: editor.programField,
    begin: editor.begin,
    async read() {
      const { board } = await editor.read();
      return {
        title: `Quantum Go · ${editor.title()}`,
        config: {
          game: "quantum-go", board,
          players: Number(setting("quantum-players")),
          groupSizes: parseGroupSizes(setting("quantum-group-sizes")),
          resolution: setting("quantum-resolution") as Resolution,
          resolveSameColor: element<HTMLInputElement>("quantum-same-color").checked,
          touchAutocollapse: element<HTMLInputElement>("quantum-autocollapse").checked,
          resolutionOrder: setting("quantum-order") as ResolutionOrder,
          failedPlacement: setting("quantum-failure") as FailedPlacement,
        },
      };
    },
  };
};
