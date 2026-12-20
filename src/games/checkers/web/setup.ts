import { checkersRules, type CheckersVariant } from "../rules.js";
import { element } from "../../../web/dom.js";
import { mountSetupFields, type InstallGameSetup } from "../../../web/setup/fields.js";
import { rectangleFields, rectangleInputs } from "../../../web/setup/rectangle-fields.js";

const checkersPresets = {
  english: { label: "English checkers", ...checkersRules({ variant: "english" }).resolved.dimensions },
  international: { label: "International draughts", ...checkersRules({ variant: "international" }).resolved.dimensions },
};

const fields = `
  <label>Preset<select id="checkers-variant"></select></label>
  ${rectangleFields("checkers", checkersPresets.english, 3)}
`;

export const installCheckersSetup: InstallGameSetup = (host, changed) => {
  const panel = mountSetupFields(host, fields);
  const preset = element<HTMLSelectElement>("checkers-variant");
  const { width, height } = rectangleInputs("checkers");
  let variant: CheckersVariant = "english";
  const custom = new Option("", "");
  custom.disabled = custom.hidden = true;
  preset.append(custom, ...Object.entries(checkersPresets).map(([value, { label, width, height }]) =>
    new Option(`${label} · ${width}×${height}`, value)));
  preset.value = variant;

  preset.addEventListener("change", () => {
    variant = preset.value as CheckersVariant;
    const size = checkersPresets[variant];
    width.value = String(size.width);
    height.value = String(size.height);
  });
  panel.addEventListener("change", () => {
    const size = checkersPresets[variant];
    custom.text = `${size.label} · Custom size`;
    preset.value = width.valueAsNumber === size.width && height.valueAsNumber === size.height ? variant : "";
    changed();
  });
  return {
    fields: panel,
    read: () => ({
      config: { game: "checkers", variant, dimensions: { width: width.valueAsNumber, height: height.valueAsNumber } },
    }),
  };
};
