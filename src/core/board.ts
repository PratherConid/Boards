import type { Id64 } from "./id.js";

export type VertexId = Id64;
export type VertexIndex = number;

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
  readonly edges: readonly (readonly [VertexIndex, VertexIndex])[];
}

export interface BoardGraph extends EmbeddedGraph {
  readonly neighbors: readonly (readonly VertexIndex[])[];
  /** A regular tiling with one palette index per vertex. */
  readonly tiling?: {
    readonly shape: "square" | "hexagon";
    readonly shades: readonly number[];
  };
}
