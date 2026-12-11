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
