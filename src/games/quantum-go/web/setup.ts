import { basicSetup, setting } from "../../../web/setup/fields.js";

const fields = `
  <label>Board width<input id="quantum-size" type="number" min="3" max="19" value="9"></label>
  <label>Reality limit<input id="quantum-limit" type="number" min="1" max="512" value="128"></label>
  <p class="panel-note">Select two or three alternative intersections, then Finish. Quantum Go is available in local play.</p>
`;

export const installQuantumSetup = basicSetup(fields, () => ({
  game: "quantum-go",
  size: Number(setting("quantum-size")),
  maxWorlds: Number(setting("quantum-limit")),
}));
