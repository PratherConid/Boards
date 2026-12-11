export function fitsOnlineGraph(board: Record<string, unknown>): boolean {
  return Array.isArray(board.vertices) && board.vertices.length <= 4096
    && Array.isArray(board.edges) && board.edges.length <= 32768;
}
