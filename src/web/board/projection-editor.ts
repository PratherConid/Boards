import { element, label } from "../dom.js";
import type { ProjectionMatrix } from "./layout.js";
import type { BoardSurface } from "./surface.js";

export class ProjectionEditor {
  private readonly details = element("board-projection");
  private readonly columns = element("projection-columns");
  private readonly rows = element("projection-rows");
  private readonly error = element("projection-error");
  private readonly matrices = new Map<string, ProjectionMatrix>();
  private matchId = "";
  private dimensions = 0;

  constructor(private readonly board: BoardSurface) {
    element("reset-projection").addEventListener("click", () => {
      this.matrices.delete(this.matchId);
      this.board.setProjection();
      if (this.board.projection) this.renderMatrix(this.board.projection);
    });
  }

  preference(matchId: string): ProjectionMatrix | undefined {
    return this.matrices.get(matchId);
  }

  show(matchId: string): void {
    const matrix = this.board.projection;
    const dimensions = matrix?.[0].length ?? 0;
    if (matchId === this.matchId && dimensions === this.dimensions) return;
    this.matchId = matchId;
    this.dimensions = dimensions;
    this.details.hidden = !matrix;
    if (matrix) this.renderMatrix(matrix);
  }

  private renderMatrix(matrix: ProjectionMatrix): void {
    const headings = matrix[0].map((_, dimension) => {
      const heading = label("th", String(dimension + 1));
      heading.scope = "col";
      heading.title = `Board dimension ${dimension + 1}`;
      return heading;
    });
    this.columns.replaceChildren(document.createElement("td"), ...headings);
    this.rows.replaceChildren(...matrix.map((values, axis) => {
      const name = "XYZ"[axis];
      const row = document.createElement("tr");
      const heading = label("th", name);
      heading.scope = "row";
      row.append(heading, ...values.map((value, dimension) => {
        const cell = document.createElement("td");
        const field = document.createElement("input");
        field.type = "text";
        field.className = "code-input";
        field.spellcheck = false;
        field.autocomplete = "off";
        field.value = String(value);
        field.setAttribute("aria-label", `${name} from board dimension ${dimension + 1}`);
        field.addEventListener("change", () => this.commit(field, axis, dimension));
        field.addEventListener("keydown", event => {
          if (event.key === "Enter") {
            event.preventDefault();
            this.commit(field, axis, dimension);
          } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            event.preventDefault();
            const current = coefficient(field.value) ?? this.board.projection![axis][dimension];
            const step = event.key === "ArrowUp" ? .05 : -.05;
            field.value = String(Number((current + step).toFixed(2)));
            this.commit(field, axis, dimension);
          }
        });
        cell.append(field);
        return cell;
      }));
      return row;
    }));
    this.feedback("");
  }

  private commit(field: HTMLInputElement, axis: number, dimension: number): void {
    const matrix = this.board.projection;
    if (!matrix) return;
    const value = coefficient(field.value);
    const previous = matrix[axis][dimension];
    field.value = String(value ?? previous);
    if (value === undefined) {
      this.feedback("Enter a finite number.");
      return;
    }
    this.feedback("");
    if (value === previous) return;
    const next: [readonly number[], readonly number[], readonly number[]] = [...matrix];
    const row = [...matrix[axis]];
    row[dimension] = value;
    next[axis] = row;
    this.board.setProjection(next);
    this.matrices.set(this.matchId, next);
  }

  private feedback(text: string): void {
    this.error.textContent = text;
    this.error.hidden = !text;
  }
}

function coefficient(value: string): number | undefined {
  const number = Number(value);
  return value.trim() && Number.isFinite(number) ? number : undefined;
}
