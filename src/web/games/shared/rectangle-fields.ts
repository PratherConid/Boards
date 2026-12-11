import type { GridDimensions } from "../../../core/grid.js";
import { element } from "../../dom.js";

export function rectangleFields(game: string, size: GridDimensions, minimumHeight: number): string {
  return `
    <div class="rule-fields">
      <label>Board width<input id="${game}-width" type="number" min="2" value="${size.width}" required></label>
      <label>Board height<input id="${game}-height" type="number" min="${minimumHeight}" value="${size.height}" required></label>
    </div>
  `;
}

export function rectangleInputs(game: string) {
  return {
    width: element<HTMLInputElement>(`${game}-width`),
    height: element<HTMLInputElement>(`${game}-height`),
  };
}
