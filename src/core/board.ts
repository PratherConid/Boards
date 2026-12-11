export type VertexId = number;
export const maxBoardVertices = 16_384;

export interface VertexDefinition {
  readonly label: string;
  readonly position?: readonly number[];
}

export interface Vertex extends VertexDefinition {
  readonly position: readonly number[];
}

export interface GraphDefinition {
  readonly vertices: readonly VertexDefinition[];
  readonly edges: readonly (readonly [VertexId, VertexId])[];
}

export interface EmbeddedGraph extends GraphDefinition {
  readonly vertices: readonly Vertex[];
}

export interface BoardGraph extends EmbeddedGraph {
  readonly neighbors: readonly (readonly VertexId[])[];
}

export function rectangularDimensions({ vertices }: Pick<EmbeddedGraph, "vertices">): readonly [number, number] | undefined {
  if (!vertices.length) return undefined;
  const [originX, originY, ...remaining] = vertices[0].position;
  if (originY === undefined) return undefined;
  let width = 1;
  while (vertices[width]?.position[1] === originY) width++;
  const height = vertices.length / width;
  if (!Number.isInteger(height) || !vertices.every(({ position: [x, y, ...extra] }, id) =>
    Math.abs(x - originX - id % width) < 1e-8 && Math.abs(y - originY - Math.floor(id / width)) < 1e-8
    && extra.every((value, axis) => value === remaining[axis]))) return undefined;
  return [width, height];
}

export function graph(definition: GraphDefinition): BoardGraph {
  if (!Array.isArray(definition?.vertices) || definition.vertices.length === 0) {
    throw new Error("A board needs at least one vertex.");
  }
  if (!Array.isArray(definition.edges)) throw new Error("A board needs a list of edges.");
  const hasLayout = definition.vertices.some(vertex => vertex?.position !== undefined);
  const dimensions = hasLayout ? definition.vertices[0]?.position?.length : 2;
  if (!dimensions) throw new Error("Supply coordinates for every vertex or leave them all blank.");
  const vertices = definition.vertices.map((entry, index) => {
    const label = entry?.label;
    const angle = index * 2 * Math.PI / definition.vertices.length;
    const position = hasLayout ? entry?.position : [Math.cos(angle), Math.sin(angle)];
    if (typeof label !== "string" || !label.trim() || !Array.isArray(position)
        || position.length !== dimensions || !position.every(Number.isFinite)) {
      throw new Error("Each vertex needs a label and matching finite coordinates.");
    }
    return { label, position: [...position] };
  });
  if (new Set(vertices.map(v => v.label.toLowerCase())).size !== vertices.length) {
    throw new Error("Board labels must be unique.");
  }
  const links = vertices.map(() => new Set<VertexId>());
  for (const edge of definition.edges) {
    if (!Array.isArray(edge) || edge.length !== 2) throw new Error("Each edge needs two vertex IDs.");
    const [first, second] = edge;
    if (!Number.isInteger(first) || !Number.isInteger(second) || !links[first] || !links[second] || first === second) {
      throw new Error("Edges must join two different vertices on the board.");
    }
    links[first].add(second);
    links[second].add(first);
  }
  const neighbors = links.map(row => [...row].sort((a, b) => a - b));
  const edges = neighbors.flatMap((row, first) =>
    row.filter(second => second > first).map(second => [first, second] as const));
  return { vertices, edges, neighbors };
}

export function fileLabel(index: number): string {
  let label = "";
  for (let value = index + 1; value > 0; value = Math.floor((value - 1) / 26)) {
    label = String.fromCharCode(65 + (value - 1) % 26) + label;
  }
  return label;
}

export function rectangularBoard(width: number, height: number, wrap = false): EmbeddedGraph {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new Error("Board width and height must be positive integers.");
  }
  const vertices: Vertex[] = [];
  const edges: [number, number][] = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const vertex = y * width + x;
      vertices.push({ label: `${fileLabel(x)}${y + 1}`, position: [x, y] });
      if (x > 0) edges.push([vertex - 1, vertex]);
      if (y > 0) edges.push([vertex - width, vertex]);
      if (wrap && x === width - 1 && width > 2) edges.push([vertex - x, vertex]);
      if (wrap && y === height - 1 && height > 2) edges.push([x, vertex]);
    }
  }
  return { vertices, edges };
}
