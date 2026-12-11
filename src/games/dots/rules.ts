import { incrementalInput, vertices, type Move, type MoveChoice, type VertexList } from "../../core/move.js";
import type { GameResult, Rules } from "../../core/rules.js";
import { dotsBoard, type DotsConfig } from "./board.js";

type EdgeChoice = MoveChoice<Move<{ edge: VertexList<readonly [number, number]> }>>;

interface Position {
  readonly actor: number;
  readonly ply: number;
  readonly edgeColors: readonly (number | null)[];
  readonly faceColors: readonly (number | null)[];
  readonly scores: readonly number[];
  readonly result: GameResult | null;
  readonly closed: number;
}

export function dotsRules(config: DotsConfig): Rules<Position, EdgeChoice> {
  const { board, faces, edgeFaces, edge } = dotsBoard(config);
  const verticesCount = board.vertices.length;
  const initial: Position = {
    actor: 0, ply: 0, edgeColors: board.edges.map(() => null), faceColors: faces.map(() => null),
    scores: [0, 0], result: null, closed: 0,
  };
  const emptyBoard = board.vertices.map(() => null);
  const targets = (position: Position, from: number) => (board.neighbors[from] ?? [])
    .filter(to => position.edgeColors[edge(from, to)!] === null);
  const input = incrementalInput<Position, EdgeChoice>(verticesCount, [], (position, prefix) => {
    if (position.result || prefix.length > 2) return { next: [] };
    if (!prefix.length) return { next: board.vertices.flatMap((_, id) => targets(position, id).length ? [id] : []) };
    const [first, second] = prefix;
    const options = targets(position, first);
    if (prefix.length === 1) return { next: options };
    if (!options.includes(second)) return { next: [] };
    const [a, b] = first < second ? [first, second] : [second, first];
    const complete: EdgeChoice = {
      move: { fields: { edge: vertices(a, b) } }, selections: [a, b],
      label: `${board.vertices[a].label}–${board.vertices[b].label}`,
    };
    return { next: [], complete };
  }, (_, move) => move.fields.edge?.kind === "vertices" ? move.fields.edge.ids : []);
  return {
    id: "dots", version: 1, title: faces.every(face => face.vertices.length === 4) ? "Dots and Boxes" : "Dots and Polygons",
    board, palette: [], seats: ["Blue", "Rust"], colors: ["#315e95", "#a65536"],
    settings: [{ label: "Claimable shapes", value: String(faces.length) }],
    initial: () => initial, input,
    view(position) {
      return {
        actor: position.result ? null : position.actor, ply: position.ply, pieces: emptyBoard, scores: position.scores, result: position.result,
        decoration: {
          edgeColors: position.edgeColors, faces: faces.flatMap(({ vertices }, i) =>
            position.faceColors[i] === null ? [] : [{ vertices, color: position.faceColors[i] }]),
        },
        notice: !position.result && position.closed ? `${position.closed} claimed · Play again` : undefined,
      };
    },
    play(position, { move }) {
      const [first, second] = move.fields.edge.ids;
      const nextEdge = edge(first, second)!;
      const actor = position.actor;
      const edgeColors = [...position.edgeColors];
      const faceColors = [...position.faceColors];
      const scores = [...position.scores];
      let closed = 0;
      edgeColors[nextEdge] = actor;
      for (const face of edgeFaces[nextEdge]) {
        if (faceColors[face] === null && faces[face].edges.every(boundary => edgeColors[boundary] !== null)) {
          faceColors[face] = actor;
          closed++;
        }
      }
      scores[actor] += closed;
      const ply = position.ply + 1;
      const result: GameResult | null = ply === board.edges.length
        ? { kind: "score", winners: scores[0] === scores[1] ? [] : [scores[0] > scores[1] ? 0 : 1], reason: "All edges claimed" } : null;
      return { actor: closed ? actor : 1 - actor, ply, edgeColors, faceColors, scores, result, closed };
    },
    resign(position, actor) {
      if (position.result || (actor !== 0 && actor !== 1)) throw new Error("That seat cannot resign.");
      return { ...position, result: { kind: "resignation", winners: [1 - actor], reason: "Resignation" } };
    },
    lastVertices(move) { return move.fields.edge.ids; },
  };
}
