import { flatRing, selectionMarks, type VertexHighlight } from "../../../web/board/highlights.js";
import type { BoardPresenter, PrepareBoard } from "../../../web/board/scene.js";
import { billboardDisc } from "../../../web/board/pieces.js";
import { graphEdges } from "../../../web/board/surfaces.js";
import { intersectionScene } from "../../../web/board/vertex-scene.js";
import { centerInfo, centerRenderer } from "../../go/web/ownership.js";
import { goBoardBackground, stoneDisplay, stoneRenderer } from "../../go/web/theme.js";

const prepare: PrepareBoard = (info, projection) => {
  const board = graphEdges(info.board, projection);
  const s = board.layout.spacing;
  const radius = .37 * s;
  const boardRing = flatRing(board.layout, { billboardDepth: 0 });
  const discRing = flatRing(board.layout, { billboardDepth: radius });
  return {
    ...board,
    backgroundColor: goBoardBackground,
    graphics: [..."0123456789"],
    describePiece(piece) {
      const color = `Color ${piece.color + 1}`;
      return piece.kind === "quantum" ? `${color} entangled group ${piece.label}` : `${color} stone`;
    },
    frame(view) {
      const drawStone = stoneRenderer(view, s);
      const drawCenter = centerRenderer(view, s, info.colors);
      const highlight: VertexHighlight = (id, color) =>
        view.position.pieces[id]?.kind === "quantum" ? discRing(id, color) : boardRing(id, color);
      return intersectionScene(board.layout, view, selectionMarks(view, highlight), (at, id, piece) => {
        if (!piece) return drawCenter(at, id);
        const color = info.colors[piece.color];
        if (piece.kind !== "quantum") return drawStone(at, id, color);
        const white = piece.color === 1;
        return billboardDisc(at, id, radius, color, {
          glyphs: piece.label, ink: white ? "#242424" : "#ffffff", rim: white ? "#897f6d" : "#171818",
        });
      });
    },
  };
};

export const boardPresenter: BoardPresenter = { prepare, displayChoices: [stoneDisplay, centerInfo], editableProjection: () => true };
