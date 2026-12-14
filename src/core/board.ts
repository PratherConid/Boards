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
  /** A regular tiling with one palette index per vertex. */
  readonly tiling?: {
    readonly shape: "square" | "hexagon";
    readonly shades: readonly number[];
  };
}
