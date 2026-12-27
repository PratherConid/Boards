import { add, scale, sub, unit, type Vec3 } from "../../../web/board/geometry.js";
import { boardLayout } from "../../../web/board/layout.js";
import { lift, shape } from "../../../web/board/primitives.js";
import type { BoardBase, BoardInfo, BoardInstance } from "../../../web/board/scene.js";
import { gridLabels } from "../../../web/board/surfaces.js";

const wood = "#f2ca89", ink = "#593519";

export function chessRectangle({ metadata }: BoardInfo) {
  return metadata && "rectangle" in metadata ? metadata.rectangle : undefined;
}

/** The lines are ink on the playing surface. Picking goes through them to
 * the half-cell on either side of each intersection, including the river. */
export function xiangqiBoard(info: BoardInfo): BoardBase {
  const rectangle = chessRectangle(info);
  if (!rectangle) throw new Error("Xiangqi display requires a rectangular grid.");
  const { board } = info;
  const { width, height, river, palaceDiagonals } = rectangle;
  const layout = boardLayout(board, .82);
  const { points, spacing: s, bounds } = layout;
  const base: BoardInstance[] = [
    shape("box", [0, 0, -.13 * s], bounds[0], bounds[1], .1 * s, "#875134"),
    shape("box", [0, 0, -.035 * s], bounds[0] - .035 * s, bounds[1] - .035 * s, .025 * s, wood),
  ];
  for (const [id, point] of points.entries()) {
    base.push(shape("quad", lift(point, -.008 * s), .5 * s, .5 * s, s, wood, id));
  }

  const at = (x: number, y: number) => points[y * width + x];
  function stroke(a: Vec3, b: Vec3, weight = .012) {
    if (a === b) return;
    const along = scale(sub(b, a), .5);
    const across = scale(unit([-along[1], along[0], 0]), s * weight);
    base.push({ mesh: "quad", at: scale(add(a, b), .5), axes: [along, across, [0, 0, s]], color: ink, overlay: true });
  }

  const lastFile = width - 1, lastRank = height - 1;
  const sharedRank = Number.isInteger(river);
  // On odd heights the middle rank belongs to both home halves. Shade it
  // without introducing a gap on one player's side or moving any pieces.
  if (sharedRank) {
    const halfWidth = at(lastFile, river)[0];
    base.push({ ...shape("quad", [0, 0, -.004 * s], halfWidth, .36 * s, s, "#dfb578"), overlay: true });
  }
  for (let y = 0; y < height; y++) stroke(at(0, y), at(lastFile, y));
  for (let x = 0; x < width; x++) {
    if (sharedRank || x === 0 || x === lastFile) stroke(at(x, 0), at(x, lastRank));
    else {
      stroke(at(x, 0), at(x, Math.floor(river)));
      stroke(at(x, Math.ceil(river)), at(x, lastRank));
    }
  }
  for (const [a, b] of palaceDiagonals) stroke(points[a], points[b]);

  const right = at(lastFile, 0)[0] + .08 * s, top = at(0, lastRank)[1] + .08 * s;
  for (const side of [-1, 1]) {
    stroke([-right, side * top, 0], [right, side * top, 0], .023);
    stroke([side * right, -top, 0], [side * right, top, 0], .023);
  }
  base.push(...gridLabels(board, layout, false, .61));
  return { layout, base, pointName: "intersections" };
}
