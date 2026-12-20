import type { Vec3 } from "../../../web/board/geometry.js";
import { shape } from "../../../web/board/primitives.js";
import { displayOption, type BoardFrameInput, type BoardInstance } from "../../../web/board/scene.js";
import { goScoring } from "../rules.js";

export const centerInfo = {
  label: "Center info",
  options: [{ label: "None", territory: false }, { label: "Territory", territory: true }],
};

/** Exact territory uses stone numbers, whereas AI estimates use zero-based colors. */
export function centerRenderer(view: BoardFrameInput, spacing: number, colors: readonly string[]) {
  const territory = displayOption(view, centerInfo).territory ? goScoring(view.position)?.territory : undefined;
  const square = (at: Vec3, half: number, color: string): BoardInstance => ({
    ...shape("quad", at, half, half, half, color), billboardDepth: .04 * spacing, overlay: true,
  });
  return (at: Vec3, site: number): BoardInstance[] => {
    const owner = territory?.[site];
    if (owner) {
      // Goes uses a quarter-cell square with a centered stroke one sixth of its side.
      const side = spacing / 4, stroke = side / 6;
      return [square(at, (side + stroke) / 2, "#888"), square(at, (side - stroke) / 2, colors[owner - 1])];
    }
    const estimate = view.control?.[site];
    if (!estimate) return [];
    const [color, support] = estimate;
    return [square(at, spacing * (.08 + .26 * (support - .5)), colors[color])];
  };
}
