import { tileMoveMarks } from "../../../web/board/highlights.js";
import { lift } from "../../../web/board/primitives.js";
import type { BoardPresenter, PrepareBoard } from "../../../web/board/scene.js";
import { disc } from "../../../web/board/pieces.js";
import { squareTiles } from "../../../web/board/surfaces.js";
import { vertexScene } from "../../../web/board/vertex-scene.js";

const flipDuration = 180;

const prepare: PrepareBoard = info => {
  const board = squareTiles(info.board, ["#4a8c67", "#5b9d79"]);
  const marks = tileMoveMarks(board.layout);
  const s = board.layout.spacing;
  const flips = new Map<number, { before: number; started: number }>();
  return {
    ...board,
    positionChanged(previous, current, now) {
      if (!previous || previous.ply === current.ply) return;
      for (const [id, piece] of current.pieces.entries()) {
        const prior = previous.pieces[id];
        if (prior?.kind === "disc" && piece?.kind === "disc" && prior.color !== piece.color) {
          flips.set(id, { before: prior.color, started: now });
        }
      }
    },
    frame(view, now) {
      for (const [id, flip] of flips) if (now - flip.started >= flipDuration) flips.delete(id);
      const frame = vertexScene(board.layout, view, (at, id, piece) => {
        if (!piece) return [];
        const flip = flips.get(id);
        if (!flip) return disc(at, id, s, info.colors[piece.color]);
        const progress = Math.max(0, (now - flip.started) / flipDuration);
        const [model] = disc(at, id, s, info.colors[progress < .5 ? flip.before : piece.color]);
        const angle = Math.PI * progress, c = Math.cos(angle), q = Math.sin(angle);
        const radius = model.axes[0][0], height = model.axes[2][2];
        return [{ ...model, at: lift(model.at, radius * q),
          axes: [[radius, 0, 0], [0, radius * c, radius * q], [0, -height * q, height * c]] }];
      }, {
        ...marks,
        selection: view.selected.map(id => board.highlight(id, "#b4df75")),
        legalColor: "#0b3928",
      });
      return { ...frame, animating: flips.size > 0 };
    },
  };
};

export const boardPresenter: BoardPresenter = { prepare };
