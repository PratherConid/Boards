import { uniformIndex } from "../../../core/chance.js";
import { element } from "../../../web/dom.js";
import { mountSetupFields, setting, type InstallGameSetup } from "../../../web/setup/fields.js";
import { fields as markup } from "./setup-fields.js";

export const installChessSetup: InstallGameSetup = (host, changed) => {
  const fields = mountSetupFields(host, markup);
  const geometry = element<HTMLSelectElement>("chess-geometry");
  const fen = element<HTMLTextAreaElement>("setup-fen");
  const number = element<HTMLInputElement>("chess-960-number");
  const random = element<HTMLButtonElement>("chess-960-random");

  function reflectOptions(): void {
    const hexagonal = geometry.value === "hexagonal";
    const chess960 = geometry.value === "960";
    const numbered = chess960 && !fen.value.trim();
    element("chess-wrap-help").hidden = geometry.value !== "cylinder";
    element("chess-hex-help").hidden = !hexagonal;
    element("chess-fen-setup").hidden = hexagonal;
    element("chess-960-setup").hidden = !chess960;
    element("chess-960-options").hidden = !numbered;
    number.disabled = !numbered;
    random.disabled = !numbered;
  }

  fields.addEventListener("change", () => {
    reflectOptions();
    changed();
  });
  fen.addEventListener("input", reflectOptions);
  random.addEventListener("click", () => {
    number.value = String(uniformIndex(960));
    changed();
  });
  reflectOptions();

  return { fields, read() {
    const layout = geometry.value;
    const startingFen = fen.value.trim();
    if (layout === "hexagonal") return { config: { game: "chess", variant: "hexagonal" } };
    if (layout === "960") {
      if (startingFen) return { config: { game: "chess", variant: "chess960", fen: startingFen } };
      return { config: { game: "chess", variant: "chess960", number: Number(number.value) }, title: `Chess960 · #${number.value}` };
    }
    if (layout === "cylinder") {
      return { config: { game: "chess", ...(startingFen && { fen: startingFen }), dimensions: { width: 8, height: 8, wrapFiles: true } } };
    }
    const [width, height] = layout.split("x").map(Number);
    return { config: { game: "chess", ...(startingFen && { fen: startingFen }), ...(layout !== "standard" && { dimensions: { width, height } }) } };
  } };
};
