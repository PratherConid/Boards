import { defaultScoring, goStonePalette, type ColorScoring, type GoOptions } from "../config.js";
import { addGoStone, checkGoSeatCount, removeGoStone } from "../setup-options.js";
import { scoringSection } from "./scoring.js";
import { button, element, label } from "../../../web/dom.js";

function addColor(rules: GoOptions): GoOptions {
  const color = goStonePalette.find(color => !rules.stones.includes(color));
  return addGoStone(rules, color ?? "#6a807b");
}

function field(caption: string, input: HTMLInputElement): HTMLLabelElement {
  const item = label("label", caption);
  item.append(input);
  return item;
}

function replace<T>(items: readonly T[], index: number, value: T): T[] {
  return items.map((item, current) => current === index ? value : item);
}

export function installGoStones(read: () => GoOptions, write: (options: GoOptions) => void) {
  const panel = element<HTMLDetailsElement>("go-stone-editor");
  const entries = element("go-stones");
  const error = element("go-stone-error");

  function settings() {
    const rules = read();
    checkGoSeatCount(rules.seatCount, rules.stones.length);
    return rules;
  }

  function render() {
    if (!panel.open) return entries.replaceChildren();
    try {
      const rules = settings();
      const scoring = defaultScoring(rules);
      entries.replaceChildren(...rules.stones.map((stone, index) => renderStone(stone, index, rules, scoring[index])));
      error.textContent = "";
    } catch (failure) {
      entries.replaceChildren();
      error.textContent = (failure as Error).message;
    }
  }

  function edit(update: (rules: GoOptions) => GoOptions, rebuild = false) {
    try {
      write(update(settings()));
      error.textContent = "";
      if (rebuild) render();
    } catch (failure) {
      error.textContent = (failure as Error).message;
    }
  }

  function limitInput(caption: string, value: number | null | undefined, update: (limit: number | null) => void) {
    const input = document.createElement("input");
    input.type = "number";
    input.min = "0";
    input.step = "1";
    input.placeholder = "Unlimited";
    input.value = value?.toString() ?? "";
    input.addEventListener("change", () => {
      if (input.validity.valid) update(input.value === "" ? null : input.valueAsNumber);
      else error.textContent = "Use a whole number of placements or leave the limit blank.";
    });
    return field(caption, input);
  }

  function renderStone(stone: string, color: number, rules: GoOptions, weights: ColorScoring) {
    // Advanced JSON can be incomplete when a user opens the color editor.
    if (!Array.isArray(weights?.captures) || weights.captures.length !== rules.seatCount
        || ![weights.stones, weights.territory, ...weights.captures].every(row =>
          Array.isArray(row) && row.length === rules.seatCount)) {
      throw new Error(`Check the scoring table for color ${color + 1} in Advanced rules JSON.`);
    }
    const item = document.createElement("fieldset");
    const heading = label("legend", String(color + 1));
    const row = label("div", "", "inline-actions");
    const picker = document.createElement("input");
    picker.type = "color";
    picker.value = stone;
    picker.setAttribute("aria-label", `Color ${color + 1}`);
    picker.addEventListener("change", () => edit(options => ({
      ...options, stones: replace(options.stones, color, picker.value),
    })));
    const remove = button("Remove color", () => edit(options => removeGoStone(options, color), true), "quiet");
    remove.setAttribute("aria-label", `Remove color ${color + 1}`);
    remove.disabled = rules.stones.length <= 1;
    row.append(picker, remove);

    const limits = document.createElement("fieldset");
    limits.append(label("legend", "Placement limits"), limitInput("Across all seats", rules.globalLimits?.[color], limit => edit(options => ({
      ...options, globalLimits: replace(options.globalLimits ?? options.stones.map(() => null), color, limit),
    }))));
    for (let seat = 0; seat < rules.seatCount; seat++) {
      limits.append(limitInput(`Seat ${seat + 1}`, rules.playerLimits?.[color]?.[seat], limit => edit(options => {
        const all = options.playerLimits ?? options.stones.map(() => Array<number | null>(options.seatCount).fill(null));
        return { ...options, playerLimits: replace(all, color, replace(all[color], seat, limit)) };
      })));
    }
    const details = scoringSection(color, weights, {
      limits,
      change: (key, seat, points) => edit(options => {
        const all = defaultScoring(options);
        const current = all[color];
        const updated = typeof key === "number"
          ? { ...current, captures: replace(current.captures, key, replace(current.captures[key], seat, points)) }
          : { ...current, [key]: replace(current[key], seat, points) };
        return { ...options, scoring: replace(all, color, updated) };
      }),
    });
    item.append(heading, row, details);
    return item;
  }

  panel.addEventListener("toggle", () => {
    if (panel.open && !entries.childElementCount) render();
  });
  element("go-add-stone").addEventListener("click", () => edit(addColor, true));
  return render;
}
