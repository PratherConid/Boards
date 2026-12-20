import { cross, faceTriangles, length, sub, unit } from "../../../web/board/geometry.js";
import { flatRing, selectionMarks } from "../../../web/board/highlights.js";
import { lift, line } from "../../../web/board/primitives.js";
import type { BoardInstance, BoardPresenter, PrepareBoard } from "../../../web/board/scene.js";
import { graphEdges } from "../../../web/board/surfaces.js";
import { intersectionScene } from "../../../web/board/vertex-scene.js";

const prepare: PrepareBoard = (info, projection) => {
  const board = graphEdges(info.board, projection);
  const highlight = flatRing(board.layout);
  const { points, spacing: s } = board.layout;
  return {
    ...board,
    frame(view) {
      const instances: BoardInstance[] = [];
      if (view.position.game !== "dots") throw new Error("Expected a Dots and Boxes position.");
      const { decoration } = view.position;
      for (const { vertices, color } of decoration.faces) {
        for (const [at, first, second] of faceTriangles(vertices.map(vertex => lift(points[vertex], -.015 * s)))) {
          const a = sub(first, at), b = sub(second, at), normal = unit(cross(a, b));
          if (length(normal)) instances.push({ mesh: "triangle", at, axes: [a, b, normal], color: info.colors[color] });
        }
      }
      for (const [id, color] of decoration.edgeColors.entries()) {
        if (color === null) continue;
        const [a, b] = info.board.edges[id];
        instances.push(line(lift(points[a], .018 * s), lift(points[b], .018 * s), .08 * s, info.colors[color]));
      }
      const frame = intersectionScene(board.layout, view, selectionMarks(view, highlight));
      return { ...frame, instances: instances.concat(frame.instances) };
    },
  };
};

export const boardPresenter: BoardPresenter = { prepare, editableProjection: () => true };
