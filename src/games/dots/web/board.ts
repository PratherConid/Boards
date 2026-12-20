import { cross, faceTriangles, length, sub, unit } from "../../../web/board/geometry.js";
import { flatRing, selectionMarks } from "../../../web/board/highlights.js";
import { lift, line } from "../../../web/board/primitives.js";
import type { BoardInstance, BoardPresenter, PrepareBoard } from "../../../web/board/scene.js";
import { graphEdges } from "../../../web/board/surfaces.js";
import { intersectionScene } from "../../../web/board/vertex-scene.js";
import { claims, forEachClaimedEdge } from "../board.js";

const prepare: PrepareBoard = (info, projection) => {
  const board = graphEdges(info.board, projection);
  const highlight = flatRing(board.layout);
  const { points, spacing: s } = board.layout;
  return {
    ...board,
    annotateVertices(position, add) {
      forEachClaimedEdge(info.board, position, (a, b, color) => {
        add(a, `${info.seats[color]} line to ${info.board.vertices[b].label}`);
        add(b, `${info.seats[color]} line to ${info.board.vertices[a].label}`);
      });
    },
    frame(view) {
      const instances: BoardInstance[] = [];
      for (const { vertices, color } of claims(view.position).faces) {
        for (const [at, first, second] of faceTriangles(vertices.map(vertex => lift(points[vertex], -.015 * s)))) {
          const a = sub(first, at), b = sub(second, at), normal = unit(cross(a, b));
          if (length(normal)) instances.push({ mesh: "triangle", at, axes: [a, b, normal], color: info.colors[color] });
        }
      }
      forEachClaimedEdge(info.board, view.position, (a, b, color) => {
        instances.push(line(lift(points[a], .018 * s), lift(points[b], .018 * s), .08 * s, info.colors[color]));
      });
      const frame = intersectionScene(board.layout, view, selectionMarks(view, highlight));
      return { ...frame, instances: instances.concat(frame.instances) };
    },
  };
};

export const boardPresenter: BoardPresenter = { prepare, editableProjection: () => true };
