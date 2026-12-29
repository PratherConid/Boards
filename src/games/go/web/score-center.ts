import { defaultGoSearchUtility, type GoSearchUtility } from "../../../core/views.generated.js";
import type { Field } from "../../../web/engine-fields.js";

export function scoreCenterFields(field: Field, saved?: GoSearchUtility) {
  const toggle = field("Use score center", "score-center", document.createElement("input"));
  toggle.type = "checkbox";
  toggle.checked = (saved?.dynamicScoreFraction ?? 0) > 0;
  const number = (label: string, key: keyof GoSearchUtility, initial: number, hint: string) => {
    const input = field(label, key, document.createElement("input"));
    input.type = "number";
    input.step = "any";
    input.min = "0";
    if (key !== "dynamicCenterScale") input.max = "1";
    input.required = true;
    input.value = String(saved?.[key] ?? initial);
    input.title = hint;
    return input;
  };
  const fraction = number("Dynamic score fraction", "dynamicScoreFraction", 0.75,
    "Share of the score term centered on the expected lead, from 0 to 1.");
  const weight = number("Center zero weight", "dynamicCenterZeroWeight", defaultGoSearchUtility.dynamicCenterZeroWeight,
    "How far to pull the expected lead toward zero, from 0 to 1.");
  const scale = number("Center scale", "dynamicCenterScale", defaultGoSearchUtility.dynamicCenterScale,
    "Positive width in units of the square root of the board's vertex count.");

  function update() {
    for (const control of [fraction, weight, scale]) control.disabled = toggle.disabled || !toggle.checked;
  }
  toggle.onchange = update;
  return {
    enable(enabled: boolean) { toggle.disabled = !enabled; update(); },
    selection(): GoSearchUtility | undefined {
      if (!toggle.checked) return;
      return {
        dynamicScoreFraction: fraction.valueAsNumber,
        dynamicCenterZeroWeight: weight.valueAsNumber,
        dynamicCenterScale: scale.valueAsNumber,
      };
    },
  };
}
