import { disclosure, label } from "../../../web/dom.js";
import type { ColorScoring } from "../config.js";

type Row = "territory" | "stones" | number;
type Change = (row: Row, seat: number, points: number) => void;

/** The matrix grows quadratically with seat count. Build it on first use
 * and keep the inputs when the section is closed and reopened. */
export function scoringSection(color: number, weights: ColorScoring, editor?: { change: Change; limits: HTMLElement }) {
  const section = disclosure(editor ? "Scoring and limits" : "Scoring");
  section.ontoggle = () => {
    if (!section.open) return;
    const table = scoringTable(color, weights, editor?.change);
    if (editor) {
      const fields = label("div", "", "rule-fields");
      fields.append(table, editor.limits);
      section.append(fields);
    } else section.append(table);
    section.ontoggle = null;
  };
  return section;
}

/** Use the same axes for setup and review. Each column awards points to one seat. */
function scoringTable(color: number, weights: ColorScoring, change?: Change): HTMLElement {
  const container = label("div", "", "go-scoring");
  const table = document.createElement("table");
  table.setAttribute("aria-label", `Scoring for color ${color + 1}`);
  const header = table.createTHead().insertRow();
  header.append(label("th", "Points for"));
  for (let i = 0; i < weights.stones.length; i++) {
    const th = label("th", `Seat ${i + 1}`);
    th.scope = "col";
    header.append(th);
  }
  const body = table.createTBody();
  function addRow(name: string, key: Row, values: readonly number[]) {
    const row = body.insertRow();
    const th = label("th", name);
    th.scope = "row";
    row.append(th);
    values.forEach((points, seat) => {
      const cell = row.insertCell();
      if (!change) {
        cell.textContent = String(points);
        return;
      }
      const input = document.createElement("input");
      input.type = "number";
      input.step = "any";
      input.required = true;
      input.value = String(points);
      input.setAttribute("aria-label", `Color ${color + 1}, ${name}, points for Seat ${seat + 1}`);
      input.addEventListener("change", () => {
        if (input.validity.valid) change(key, seat, input.valueAsNumber);
      });
      cell.append(input);
    });
  }
  addRow("Territory", "territory", weights.territory);
  addRow("Stone", "stones", weights.stones);
  weights.captures.forEach((row, seat) => addRow(`Captured by Seat ${seat + 1}`, seat, row));
  container.append(table);
  return container;
}
