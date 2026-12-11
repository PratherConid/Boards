import { graph, rectangularBoard, triangularBoard, type GraphDefinition } from "../core/board.js";
import { diagonalGrid, hexBoard, latticeBoard, twistedSquareBoard } from "../core/topologies.js";
import { goesBoard } from "../games/go/goes-import.js";
import { element } from "./dom.js";

const generators = {
  rectangle: { initial: "5, 5", help: "Width and height.", build: ([width, height]: number[]) => rectangularBoard(width, height) },
  diagonal: { initial: "7, 7, 2", help: "Width, height, and the interval between diagonal connections.", build: ([width, height, interval]: number[]) => diagonalGrid(width, height, interval) },
  triangle: { initial: "7", help: "Number of vertices along a side.", build: ([size]: number[]) => triangularBoard(size) },
  torus: { initial: "7, 7", help: "Width and height, with opposite edges joined.", build: ([width, height]: number[]) => rectangularBoard(width, height, true) },
  hex: { initial: "7, 7", help: "Width and height of a grid with six neighbors per interior vertex.", build: ([width, height]: number[]) => hexBoard(width, height) },
  twist: { initial: "3, 3, 2", help: "Tile columns, tile rows, and side length of each rotated tile.", build: ([columns, rows, size]: number[]) => twistedSquareBoard(columns, rows, size) },
  glued: { initial: "3, 3, 2", help: "Tile columns, tile rows, and side length of each corner-joined tile.", build: ([columns, rows, size]: number[]) => twistedSquareBoard(columns, rows, size, "corner") },
  lattice: { initial: "4, 4, 4", help: "A size for each axis. Use up to six axes.", build: latticeBoard },
};

function coordinates(value: string): number[] {
  const parts = value.split(",").map(part => part.trim());
  if (parts.some(part => !part || !Number.isFinite(Number(part)))) throw new Error("Enter numbers separated by commas.");
  return parts.map(Number);
}

function generatedBoard(kind: keyof typeof generators, values: number[]) {
  if (values.some(value => !Number.isInteger(value) || value < 1)) throw new Error("Board dimensions must be positive integers.");
  if (kind !== "lattice" && values.length !== generators[kind].initial.split(",").length) {
    throw new Error(generators[kind].help);
  }
  const count = kind === "triangle" ? values[0] * (values[0] + 1) / 2
    : kind === "diagonal" ? values[0] * values[1]
      : values.reduce((product, size) => product * size, 1) * (kind === "twist" || kind === "glued" ? values[2] : 1);
  if (count > 16384) throw new Error("Choose dimensions with at most 16,384 vertices.");
  return generators[kind].build(values);
}

export function installGraphEditor(changed: () => void) {
  const input = element<HTMLTextAreaElement>("setup-graph");
  const names = element<HTMLDataListElement>("graph-labels");
  const error = element("graph-error");
  const shape = element<HTMLSelectElement>("graph-shape");
  const dimensions = element<HTMLInputElement>("graph-dimensions");
  const value = (id: string) => element<HTMLInputElement>(id).value.trim();
  const selectedShape = () => shape.value as keyof typeof generators;
  const read = (): GraphDefinition => {
    const { vertices, edges } = graph(JSON.parse(input.value) as GraphDefinition);
    return { vertices, edges };
  };
  const list = (board: GraphDefinition) => {
    names.replaceChildren(...board.vertices.slice(0, 500).map(({ label }) => new Option(label, label)));
  };
  const write = (board: GraphDefinition) => {
    const { vertices, edges } = graph(board);
    input.value = JSON.stringify({ vertices, edges }, null, 2);
    list({ vertices, edges });
    changed();
  };
  const on = (id: string, edit: () => GraphDefinition) => {
    element(id).addEventListener("click", () => {
      try { write(edit()); error.textContent = ""; }
      catch (failure) { error.textContent = (failure as Error).message; }
    });
  };

  shape.addEventListener("change", showDimensions);
  function showDimensions() {
    const { initial, help } = generators[selectedShape()];
    dimensions.value = initial;
    element("graph-dimensions-help").textContent = help;
  }
  showDimensions();
  on("graph-generate", () => generatedBoard(selectedShape(), coordinates(dimensions.value)));
  on("graph-cleg-generate", () => goesBoard(element<HTMLTextAreaElement>("graph-cleg-source").value));
  on("graph-set-vertex", () => {
    const board = read();
    const label = value("graph-vertex-name");
    const position = coordinates(value("graph-position"));
    const current = find(board, label);
    const vertices = [...board.vertices];
    vertices[current < 0 ? vertices.length : current] = { label, position };
    return { vertices, edges: board.edges };
  });
  on("graph-remove-vertex", () => {
    const board = read();
    const current = requireVertex(board, value("graph-vertex-name"));
    const vertices = board.vertices.filter((_, index) => index !== current);
    const edges = board.edges.filter(edge => !edge.includes(current))
      .map(([a, b]) => [a > current ? a - 1 : a, b > current ? b - 1 : b] as const);
    return { vertices, edges };
  });
  on("graph-toggle-edge", () => {
    const board = read();
    const a = requireVertex(board, value("graph-edge-start"));
    const b = requireVertex(board, value("graph-edge-end"));
    const [first, second] = a < b ? [a, b] : [b, a];
    const index = board.edges.findIndex(([left, right]) => left === first && right === second);
    const edges = index < 0 ? [...board.edges, [first, second] as const] : board.edges.filter((_, id) => id !== index);
    return { vertices: board.vertices, edges };
  });
  input.addEventListener("change", () => {
    try { list(read()); error.textContent = ""; }
    catch (failure) { error.textContent = (failure as Error).message; }
    changed();
  });
  return { read, initialize: (board: GraphDefinition) => { if (!input.value.trim()) write(board); } };
}

function find(board: GraphDefinition, label: string): number {
  return board.vertices.findIndex(vertex => vertex.label.toLowerCase() === label.toLowerCase());
}

function requireVertex(board: GraphDefinition, label: string): number {
  const index = find(board, label);
  if (index < 0) throw new Error("Enter an existing vertex label.");
  return index;
}
