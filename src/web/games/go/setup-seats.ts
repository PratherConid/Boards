import { defaultStoneOwners, type GoOptions } from "../../../games/go/config.js";
import { addGoSeat, addGoStone, removeGoSeat, removeGoStone } from "../../../games/go/setup-options.js";
import { button, element, label } from "../../dom.js";

const newColors = ["#b65852", "#438670", "#dab052", "#526eaa", "#8a59a2", "#ba7542"];

function field(caption: string, input: HTMLInputElement): HTMLLabelElement {
  const item = label("label", caption);
  item.append(input);
  return item;
}

function replace<T>(items: readonly T[], index: number, value: T): T[] {
  return items.map((item, current) => current === index ? value : item);
}

export function installGoSeats(read: () => GoOptions, write: (options: GoOptions) => void) {
  const panel = element<HTMLDetailsElement>("go-seat-editor");
  const seats = element("go-seats");
  const stones = element("go-stones");
  const error = element("go-seat-error");

  function edit(update: (rules: GoOptions) => GoOptions, rebuild = false) {
    try {
      write(update(read()));
      error.textContent = "";
      if (rebuild) render();
    } catch (failure) {
      error.textContent = (failure as Error).message;
    }
  }

  function nameInput(value: string, caption: string, update: (name: string) => void) {
    const input = document.createElement("input");
    input.value = value;
    input.maxLength = 60;
    input.addEventListener("change", () => {
      if (input.value.trim()) update(input.value.trim());
      else error.textContent = "Enter a name.";
    });
    return field(caption, input);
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

  function renderSeat(name: string, index: number, rules: GoOptions) {
    const remove = button("Remove", () => edit(options => removeGoSeat(options, index), true), "quiet");
    remove.disabled = rules.seats.length <= 2;
    remove.setAttribute("aria-label", `Remove seat ${name}`);
    const input = nameInput(name, `Seat ${index + 1}`, value => edit(options => ({
      ...options, seats: replace(options.seats, index, value),
    }), true));
    const row = label("div", "", "inline-actions");
    row.append(input, remove);
    return row;
  }

  function renderStone(stone: GoOptions["stones"][number], color: number, rules: GoOptions) {
    const item = document.createElement("fieldset");
    const heading = label("legend", stone.name);
    const row = label("div", "", "inline-actions");
    const recolor = (attributes: Partial<GoOptions["stones"][number]>) => edit(options => ({
      ...options, stones: replace(options.stones, color, { ...options.stones[color], ...attributes }),
    }));
    const picker = document.createElement("input");
    picker.type = "color";
    picker.value = stone.color;
    picker.addEventListener("change", () => recolor({ color: picker.value }));
    const remove = button("Remove color", () => edit(options => removeGoStone(options, color), true), "quiet");
    remove.disabled = rules.stones.length <= 1;
    row.append(nameInput(stone.name, "Name", name => { recolor({ name }); heading.textContent = name; }), field("Color", picker));

    const owners = defaultStoneOwners(rules)[color];
    const assignments = document.createElement("fieldset");
    assignments.append(label("legend", "Counts toward score"));
    for (const [index, name] of rules.seats.entries()) {
      const check = document.createElement("input");
      check.type = "checkbox";
      check.checked = owners.includes(index);
      check.addEventListener("change", () => edit(options => {
        const all = defaultStoneOwners(options);
        const selected = new Set(all[color]);
        if (check.checked) selected.add(index);
        else selected.delete(index);
        return { ...options, stoneOwners: replace(all, color, [...selected]) };
      }));
      const option = label("label", "", "choice");
      option.append(check, document.createTextNode(name));
      assignments.append(option);
    }

    const limits = document.createElement("fieldset");
    limits.append(label("legend", "Placement limits"), limitInput("Across all seats", rules.globalLimits?.[color], limit => edit(options => ({
      ...options, globalLimits: replace(options.globalLimits ?? options.stones.map(() => null), color, limit),
    }))));
    for (const [seat, name] of rules.seats.entries()) {
      limits.append(limitInput(name, rules.playerLimits?.[color]?.[seat], limit => edit(options => {
        const all = options.playerLimits ?? options.stones.map(() => options.seats.map(() => null));
        return { ...options, playerLimits: replace(all, color, replace(all[color], seat, limit)) };
      })));
    }
    const details = document.createElement("details");
    const fields = label("div", "", "rule-fields");
    fields.append(assignments, limits);
    details.append(label("summary", "Owners and limits"), fields);
    item.append(heading, row, details, remove);
    return item;
  }

  function render(): void {
    if (!panel.open) return;
    try {
      const rules = read();
      seats.replaceChildren(...rules.seats.map((name, index) => renderSeat(name, index, rules)));
      stones.replaceChildren(...rules.stones.map((stone, index) => renderStone(stone, index, rules)));
      error.textContent = "";
    } catch (failure) {
      seats.replaceChildren();
      stones.replaceChildren();
      error.textContent = (failure as Error).message;
    }
  }

  panel.addEventListener("toggle", render);
  element("go-add-seat").addEventListener("click", () => edit(addGoSeat, true));
  element("go-add-stone").addEventListener("click", () => edit(rules => {
    const color = newColors.find(color => rules.stones.every(stone => stone.color !== color));
    return addGoStone(rules, color ?? "#6a807b");
  }, true));
  return render;
}
