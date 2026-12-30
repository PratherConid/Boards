import { goStonePalette, type ColorScoring, type GoOptions } from "../config.js";
import { addGoStone, checkGoSeatCount, removeGoStone } from "../setup-options.js";
import { scoringSection } from "./scoring.js";
import { installScoringGenerator } from "./setup-scoring.js";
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

export function installGoStones(read: () => GoOptions, write: (options: GoOptions, colorsChanged: boolean) => void) {
  const panel = element<HTMLDetailsElement>("go-stone-editor");
  const entries = element("go-stones");
  const error = element("go-stone-error");
  const generator = installScoringGenerator();
  const status = element("go-scoring-status");
  let editors: ReturnType<typeof renderStone>[] = [];

  function settings() {
    const rules = read();
    checkGoSeatCount(rules.seatCount, rules.stones.length);
    return rules;
  }

  function render() {
    editors = [];
    status.textContent = "";
    try {
      const rules = settings();
      generator.refresh(rules);
      error.textContent = "";
      if (!panel.open) return entries.replaceChildren();
      editors = rules.stones.map((stone, index) => renderStone(stone, index, rules, rules.scoring[index]));
      entries.replaceChildren(...editors.map(editor => editor.item));
    } catch (failure) {
      entries.replaceChildren();
      error.textContent = (failure as Error).message;
    }
  }

  function edit(update: (rules: GoOptions) => GoOptions, after?: (rules: GoOptions) => void) {
    try {
      const current = settings();
      const rules = update(current);
      write(rules, rules.stones !== current.stones);
      error.textContent = "";
      after?.(rules);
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
    }), generator.refresh));
    const remove = button("Remove color", () => edit(options => removeGoStone(options, color), () => {
      generator.remove(color);
      render();
    }), "quiet");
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
        const all = options.scoring;
        const current = all[color];
        const updated = typeof key === "number"
          ? { ...current, captures: replace(current.captures, key, replace(current.captures[key], seat, points)) }
          : { ...current, [key]: replace(current[key], seat, points) };
        return { ...options, scoring: replace(all, color, updated) };
      }),
    });
    item.append(heading, row, details.section);
    return { item, updateScoring: details.update };
  }

  panel.addEventListener("toggle", () => {
    if (panel.open && !entries.childElementCount) render();
  });
  panel.addEventListener("change", () => { status.textContent = ""; });
  element("go-add-stone").addEventListener("click", () => edit(addColor, render));
  element("go-generate-scoring").addEventListener("click", () => edit(generator.generate, rules => {
    // Generation can also repair an incomplete scoring table in the JSON editor.
    if (!editors.length) render();
    else editors.forEach((editor, i) => editor.updateScoring(rules.scoring[i]));
    status.textContent = "Applied";
  }));
  return { render, fromPreset: generator.fromPreset };
}
