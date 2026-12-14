import type { GoOptions, GoTurn } from "../config.js";
import { button, element, label } from "../../../web/dom.js";

const groups = [
  ["stones", "Offered"],
  ["protected", "Protected"],
  ["friendly", "Friendly"],
] as const;

export function installGoTurns(read: () => GoOptions, apply: (turns: readonly GoTurn[]) => void) {
  const panel = element<HTMLDetailsElement>("go-turn-editor");
  const entries = element("go-turns");
  const error = element("go-turn-error");
  const expanded = new Set<number>();

  const render = () => {
    // A new preset must also discard invalid inputs in a collapsed schedule.
    if (!panel.open) return entries.replaceChildren();
    error.textContent = "";
    try {
      const rules = read();
      if (!Number.isSafeInteger(rules.seatCount) || rules.seatCount < 1 || !Array.isArray(rules.stones) || !Array.isArray(rules.turns)) {
        throw new Error("Supply a seat count, stones, and a turn list first.");
      }
      entries.replaceChildren(...rules.turns.map((turn, index) => renderTurn(turn, index, rules)));
    } catch (failure) {
      error.textContent = (failure as Error).message;
      entries.replaceChildren();
    }
  };

  function edit(update: (turns: GoTurn[], rules: GoOptions) => void, rebuild = false): void {
    try {
      const rules = read();
      const turns = [...rules.turns];
      update(turns, rules);
      apply(turns);
      if (rebuild) render();
    } catch (failure) {
      error.textContent = (failure as Error).message;
    }
  }

  function renderTurn(turn: GoTurn, index: number, { seatCount, stones, turns }: GoOptions) {
    const item = document.createElement("details");
    const summary = document.createElement("summary");
    const summaryText = (value: GoTurn) => {
      const colors = value.stones.length === 1 ? "Color" : "Colors";
      const offered = value.stones.length ? `${colors} ${value.stones.join(", ")}` : "Pass only";
      return `${index + 1}. Seat ${value.player + 1} · ${offered}`;
    };
    summary.textContent = summaryText(turn);
    item.append(summary);
    item.open = expanded.has(index);
    item.addEventListener("toggle", () => { if (item.open) expanded.add(index); else expanded.delete(index); });
    const seatLabel = document.createElement("label");
    seatLabel.textContent = "Seat";
    const seat = document.createElement("input");
    seat.type = "number";
    seat.min = "1";
    seat.max = String(seatCount);
    seat.required = true;
    seat.value = String(turn.player + 1);
    const change = (update: (value: GoTurn) => GoTurn) => edit(rows => {
      const value = update(rows[index]);
      rows[index] = value;
      summary.textContent = summaryText(value);
    });
    seat.addEventListener("change", () => {
      if (seat.validity.valid) change(value => ({ ...value, player: seat.valueAsNumber - 1 }));
    });
    seatLabel.append(seat);
    item.append(seatLabel);

    const choices = label("div", "", "rule-fields");
    for (const [key, name] of groups) {
      const group = document.createElement("fieldset");
      const title = document.createElement("legend");
      title.textContent = name;
      group.append(title);
      for (const [id, stone] of stones.entries()) {
        const choice = document.createElement("label");
        choice.className = "choice";
        const check = document.createElement("input");
        check.type = "checkbox";
        check.checked = turn[key]?.includes(id + 1) ?? false;
        check.addEventListener("change", () => change(current => {
          const colors = new Set(current[key] ?? []);
          if (check.checked) colors.add(id + 1);
          else colors.delete(id + 1);
          return { ...current, [key]: [...colors].sort((a, b) => a - b) };
        }));
        const swatch = label("span", "", "stone-swatch");
        swatch.style.backgroundColor = stone;
        choice.append(check, swatch, document.createTextNode(String(id + 1)));
        group.append(choice);
      }
      choices.append(group);
    }
    const arrange = label("div", "", "inline-actions");
    for (const [text, offset] of [["Move up", -1], ["Move down", 1]] as const) {
      const target = index + offset;
      const move = button(text, () => edit(rows => {
        [rows[index], rows[target]] = [rows[target], rows[index]];
        expanded.delete(index);
        expanded.add(target);
      }, true));
      move.disabled = target < 0 || target >= turns.length;
      arrange.append(move);
    }
    const remove = button("Remove turn", () => edit(rows => { rows.splice(index, 1); }, true), "quiet");
    remove.disabled = turns.length <= 1;
    arrange.append(remove);
    item.append(choices, arrange);
    return item;
  }

  panel.addEventListener("toggle", () => {
    if (panel.open && !entries.childElementCount) render();
  });
  element("go-add-turn").addEventListener("click", () => edit((turns, { seatCount, stones }) => {
    const player = ((turns.at(-1)?.player ?? -1) + 1) % seatCount;
    expanded.add(turns.length);
    turns.push({ player, stones: [player % stones.length + 1] });
  }, true));
  return render;
}
