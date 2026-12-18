import type { BoardGraph } from "../../../core/board.js";

const files = "ABCDEFGHJKLMNOPQRSTUVWXYZ";

function coordinate(x: number, y: number) {
  let column = "";
  for (let n = x + 1; n; n = Math.floor((n - 1) / files.length)) column = files[(n - 1) % files.length] + column;
  return column + (y + 1);
}

function distances(board: BoardGraph, start: number) {
  const queue = [start];
  const distance = new Array<number>(board.vertices.length).fill(-1);
  distance[start] = 0;
  for (const site of queue) {
    for (const next of board.neighbors[site]) {
      if (distance[next] !== -1) continue;
      distance[next] = distance[site] + 1;
      queue.push(next);
    }
  }
  return distance;
}

/** Distances from adjacent corners determine x and y on a rectangular grid.
 * Check the entire edge set before using those coordinates. Vertex order only
 * chooses an orientation (A1, B1, … on the standard rectB construction). */
export function gtpBoard(board: BoardGraph) {
  const corners = board.neighbors.flatMap((row, i) => row.length === 2 ? [i] : []);
  if (corners.length !== 4) return;
  const a = distances(board, corners[0]);
  const diameter = Math.max(...corners.map(i => a[i]));
  const right = corners.find(i => a[i] > 0 && a[i] < diameter);
  if (right === undefined) return;
  const b = distances(board, right);
  const width = a[right] + 1, height = a.length / width;
  if (!Number.isInteger(height) || height < 2) return;
  const cells: number[] = [];
  const points: string[] = [];
  const ownershipIndex: number[] = [];
  for (let site = 0; site < a.length; ++site) {
    const x = (a[site] - b[site] + width - 1) / 2;
    const y = a[site] - x;
    if (!Number.isInteger(x) || x < 0 || x >= width || y < 0 || y >= height) return;
    const cell = x + width * y;
    if (cells[cell] !== undefined) return;
    cells[cell] = site;
    points[site] = coordinate(x, y);
    // GTP numbers rows from the bottom. Ownership starts at the top left.
    ownershipIndex[site] = x + width * (height - 1 - y);
  }
  for (const [cell, site] of cells.entries()) {
    const neighbors = board.neighbors[site];
    const x = cell % width;
    const degree = 4 - Number(x === 0 || x === width - 1) - Number(cell < width || cell >= cells.length - width);
    if (neighbors.length !== degree
      || (x + 1 < width && !neighbors.includes(cells[cell + 1]))
      || (cell + width < cells.length && !neighbors.includes(cells[cell + width]))) return;
  }
  return { width, height, points, ownershipIndex };
}
