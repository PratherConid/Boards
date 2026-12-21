import type { PieceView } from "../../../core/rules.js";
import { flatRing, selectionMarks, tileMoveMarks } from "../../../web/board/highlights.js";
import type { BoardLayout } from "../../../web/board/layout.js";
import { billboardDisc, disc, prismPiece, type PrismPiece } from "../../../web/board/pieces.js";
import { shape } from "../../../web/board/primitives.js";
import type { BoardBase, BoardFrameInput, BoardGraphic, BoardInfo, BoardInstance, PrepareBoard, PreparedBoard } from "../../../web/board/scene.js";
import { graphEdges, hexTiles, squareSelection, squareTiles } from "../../../web/board/surfaces.js";
import { intersectionScene, vertexScene } from "../../../web/board/vertex-scene.js";

type FlatSurface = "square" | "hexagon" | "intersection";

interface PieceStyle {
  readonly graphics: readonly BoardGraphic[];
  model(piece: PieceView): PrismPiece | { glyph: string; ink: string };
  selection(view: BoardFrameInput): readonly number[];
  positionHighlight?(layout: BoardLayout, surface: FlatSurface | { billboardDepth: number }): (id: number) => BoardInstance;
  describePiece?: PreparedBoard["describePiece"];
}

const hexPalette = ["#eadbb9", "#a5b3a1", "#738b78"];
const hexSelection = ["#afdc82", "#79bd73", "#429660"];

/** Chess-style games share tile geometry and billboards. The presenter
 * supplies its own pieces and decides which selections remain highlighted. */
export function pieceBoard(style: PieceStyle) {
  const graph: PrepareBoard = (info, projection) => {
    const board = graphEdges(info.board, projection);
    const s = board.layout.spacing;
    const radius = .44 * s;
    const highlight = flatRing(board.layout, { billboardDepth: radius });
    const positionHighlight = style.positionHighlight?.(board.layout, { billboardDepth: radius });
    return {
      ...board,
      graphics: style.graphics,
      describePiece: style.describePiece,
      frame(view) {
        const legal = new Set(view.selected.length ? view.enabled : []);
        const marks = selectionMarks({ ...view, selected: style.selection(view) }, highlight);
        return intersectionScene(board.layout, view, { ...marks, positionHighlight }, (at, id, piece) => {
          if (piece) {
            const model = style.model(piece);
            if ("glyph" in model) {
              const token = billboardDisc(at, id, radius, info.colors[piece.color], { glyphs: model.glyph, ink: model.ink });
              if (legal.has(id) && view.focus !== id) token.push(highlight(id, "#4a7962"));
              return token;
            }
            const { body, top } = model;
            const face = top
              ? { ...shape("quad", at, radius, radius, radius, "#fff", id), graphic: top, billboardDepth: radius }
              : { ...shape(body, at, radius, radius, .01 * s, info.colors[piece.color], id), billboardDepth: radius };
            return legal.has(id) && view.focus !== id ? [face, highlight(id, "#4a7962")] : [face];
          }
          if (!legal.has(id)) return [];
          const r = .148 * s;
          return [{ ...shape("circle", at, r, r, r, "#4a7962"), billboardDepth: r, overlay: true }];
        });
      },
    };
  };

  function flat(info: BoardInfo, board: BoardBase, surface: FlatSurface, selectedTile?: (id: number) => BoardInstance): PreparedBoard {
    const marks = tileMoveMarks(board.layout, surface === "square" ? .48 : .49);
    const positionHighlight = style.positionHighlight?.(board.layout, surface);
    const { spacing } = board.layout;
    const size = surface === "hexagon" ? .47 : undefined;
    return {
      ...board,
      graphics: style.graphics,
      describePiece: style.describePiece,
      frame: view => vertexScene(board.layout, view, (at, id, piece) => {
        if (!piece) return [];
        const model = style.model(piece);
        return "glyph" in model ? disc(at, id, spacing, info.colors[piece.color], model)
          : prismPiece(at, id, spacing, info.colors[piece.color], model, size);
      }, {
        ...marks,
        positionHighlight,
        selection: selectedTile ? style.selection(view).map(selectedTile)
          : selectionMarks({ ...view, selected: style.selection(view) }, marks.highlight).selection,
        showLegal: view.selected.length > 0,
        occupiedMarker: surface === "square" ? "squareCorners" : "highlight",
      }),
    };
  }

  const tiles: PrepareBoard = info => {
    const { tiling } = info.board;
    if (tiling?.shape === "hexagon") {
      const board = hexTiles(info.board, "flat", tiling.shades.map(shade => hexPalette[shade]));
      return flat(info, board, "hexagon", id => board.highlight(id, hexSelection[tiling.shades[id]]));
    }
    const board = squareTiles(info.board);
    return flat(info, board, "square", squareSelection(info.board, board));
  };

  return { graph, tiles, intersections: (info: BoardInfo, board: BoardBase) => flat(info, board, "intersection") };
}
