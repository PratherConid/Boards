import { element, label } from "../dom.js";
import { defaultProjection, type ProjectionMatrix } from "./layout.js";

export class ProjectionEditor {
  private readonly details = element("board-projection");
  private readonly columns = element("projection-columns");
  private readonly rows = element("projection-rows");
  private readonly error = element("projection-error");
  private readonly matrices = new Map<string, ProjectionMatrix>();
  private active?: { id: string; defaults: ProjectionMatrix };

  constructor(private readonly change: (matrix: ProjectionMatrix) => void) {
    element("reset-projection").addEventListener("click", () => {
      if (!this.active) return;
      const { id, defaults } = this.active;
      this.matrices.delete(id);
      this.change(defaults);
      this.renderMatrix(defaults);
    });
  }

  show(matchId: string, dimensions?: number): ProjectionMatrix | undefined {
    this.details.hidden = dimensions === undefined;
    if (dimensions === undefined) {
      this.active = undefined;
      return undefined;
    }
    if (this.active?.id === matchId && this.active.defaults[0].length === dimensions) {
      return this.currentMatrix();
    }
    if (this.matrices.get(matchId)?.[0].length !== dimensions) this.matrices.delete(matchId);
    this.active = { id: matchId, defaults: defaultProjection(dimensions) };
    const matrix = this.currentMatrix()!;
    this.renderMatrix(matrix);
    return matrix;
  }

  private currentMatrix(): ProjectionMatrix | undefined {
    return this.active && (this.matrices.get(this.active.id) ?? this.active.defaults);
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
            const current = coefficient(field.value) ?? this.currentMatrix()?.[axis][dimension];
            if (current === undefined) return;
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
    const matrix = this.currentMatrix();
    if (!matrix || !this.active) return;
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
    this.change(next);
    this.matrices.set(this.active.id, next);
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
