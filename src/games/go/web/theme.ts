import type { Vec3 } from "../../../web/board/geometry.js";
import { billboardDisc } from "../../../web/board/pieces.js";
import { shape } from "../../../web/board/primitives.js";
import { displayOption, type BoardFrameInput, type BoardInstance } from "../../../web/board/scene.js";

export const goBoardBackground = "#dcb35c";

export const stoneDisplay = {
  label: "Stone Display",
  options: [{ label: "Billboard", billboard: true }, { label: "Sphere", billboard: false }],
};

type DrawStone = (at: Vec3, id: number, color: string) => BoardInstance[];

export function stoneRenderer(view: BoardFrameInput, spacing: number): DrawStone {
  if (displayOption(view, stoneDisplay).billboard) {
    const radius = .42 * spacing;
    return (at, id, color) => billboardDisc(at, id, radius, color, { rim: "#333" });
  }
  const radius = .41 * spacing;
  return (at, id, color) => [shape("sphere", at, radius, radius, radius, color, id)];
}
