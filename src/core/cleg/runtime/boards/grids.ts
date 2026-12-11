import { type BoardConfig, assert, Embedding } from '../types.js';
import { checkBoardSize, latticeSize } from '../limits.js';
import { zeroAdj } from '../topology.js';
import { make, fromNeighbors } from './config.js';
import { rasterizeString, getFont } from '../glyphRaster.js';
import { nodeInducedSubgraph } from './transforms.js';

/** A board with `w` nodes forming a simple line: node `i` is connected to node `i + 1`. */
export function linearBoard(w: number): BoardConfig {
    assert(w > 0, `w must be positive, got w=${w}`);
    checkBoardSize(w);
    const pos: number[][] = [];
    for (let i = 0; i < w; i++) pos.push([i - (w - 1) / 2]);
    const adj = zeroAdj(w);
    for (let i = 0; i < w - 1; i++) {
        adj[i][i + 1] = 1;
        adj[i + 1][i] = 1;
    }
    return make(new Embedding(1, pos), adj);
}

/** A rectangular board with width `w` and height `h`. Each node is identified by (col, row) where 0 ≤ col < w, 0 ≤ row < h. */
export function rectangularBoard(w: number, h: number): BoardConfig {
    return hypercuboidBoard(2, [w, h]);
}

/**
 * A rectangular board with width `w` and height `h` where diagonally adjacent nodes are also
 * connected, but only at every `m`-th square.
 */
export function rectangularDiagonalBoard(w: number, h: number, m: number): BoardConfig {
    assert(w > 0 && h > 0 && m > 0, `w, h, and m must be positive, got w=${w} h=${h} m=${m}`);
    checkBoardSize(latticeSize([w, h]));
    const pos: number[][] = [];
    for (let r = 0; r < h; r++)
        for (let c = 0; c < w; c++)
            pos.push([c - (w - 1) / 2, r - (h - 1) / 2]);
    const adj = zeroAdj(w * h);
    const dirs: [number, number][] = [[0,1],[1,0],[0,-1],[-1,0],[1,1],[-1,1]];
    for (let r = 0; r < h; r++) {
        for (let c = 0; c < w; c++) {
            for (const [dr, dc] of dirs) {
                const nr = r + dr, nc = c + dc;
                if (nr < 0 || nr >= h || nc < 0 || nc >= w) continue;
                if (Math.abs(dr) === 1 && Math.abs(dc) === 1 && m > 1 &&
                  ((r + Math.floor((dr - 1) / 2)) % m !== 0 || c % m !== 0)) continue;
                adj[r*w+c][nr*w+nc] = 1;
                adj[nr*w+nc][r*w+c] = 1;
            }
        }
    }
    return make(pos, adj);
}

/**
 * A cubical board with width `w`, height `h` and depth `d`. Each node is identified by
 * (col, row, slice) where 0 ≤ col < w, 0 ≤ row < h, 0 ≤ slice < d.
 */
export function cubeLatticeBoard(w: number, h: number, d: number): BoardConfig {
    return hypercuboidBoard(3, [w, h, d]);
}

/**
 * The `meshdim`-skeleton of a `dims.length`-dimensional hypercuboid with `dims[i]` points along
 * axis `i`: a node survives (occurs on the board) iff at most `meshdim` of its coordinates are
 * strictly interior to their own axis (i.e. neither 0 nor `dims[i] - 1`) - equivalently, iff it
 * lies on some axis-aligned face of dimension <= `meshdim`. Surviving nodes keep the plain grid
 * adjacency (connected iff they differ by exactly 1 in exactly one coordinate); `rectangularBoard`
 * (below)/`cubeLatticeBoard` (above) are now just this function called with `meshdim` equal to
 * their own full dimension count (so nothing is ever excluded) and 2/3 dims.
 *
 * `meshdim = dims.length` (or higher) keeps everything - the full solid hypercuboid, same as
 * before this parameter existed. `meshdim = 0` keeps only the `2**dims.length` corners (each
 * coordinate pinned to an extreme), though at that point they're never adjacent to each other -
 * corners are only ever unit-step apart from an interior point, and interior points are exactly
 * what a small meshdim excludes. `meshdim = k - 1` (for `dims.length = k`) is the hollow surface
 * of the hypercuboid: e.g. a 3D box's own 6 rectangular faces, glued at their shared edges, with
 * the solid interior excluded - a 4D hypercuboid's `meshdim = 3` gives 8 solid cuboid facets glued
 * at their shared square faces, and so on.
 */
export function hypercuboidBoard(meshdim: number, dims: number[]): BoardConfig {
    assert(dims.length >= 1, `dims must have at least 1 entry, got ${dims.length}`);
    assert(dims.every(d => d > 0), `every dimension must be positive, got [${dims.join(', ')}]`);
    assert(Number.isInteger(meshdim) && meshdim >= 0, `meshdim must be a non-negative integer, got ${meshdim}`);
    const k = dims.length;
    const fullN = latticeSize(dims);

    const strides = new Array(k);
    strides[0] = 1;
    for (let i = 1; i < k; i++) strides[i] = strides[i - 1] * dims[i - 1];
    const fullIdx = (coords: number[]) => coords.reduce((s, c, i) => s + c * strides[i], 0);
    const coordsOf = (n: number) => {
        const coords = new Array(k);
        for (let i = 0; i < k; i++) { coords[i] = n % dims[i]; n = Math.floor(n / dims[i]); }
        return coords;
    };
    const isInterior = (c: number, dim: number) => c > 0 && c < dim - 1;

    // Only surviving nodes get a board index (compacted, in ascending full-lattice-index order) -
    // boardIdxOf maps a full-lattice index to that compacted index, absent for a culled node.
    const boardIdxOf = new Map<number, number>();
    const survivingCoords: number[][] = [];
    const pos: number[][] = [];
    for (let n = 0; n < fullN; n++) {
        const coords = coordsOf(n);
        const interiorCount = coords.reduce((cnt, c, i) => cnt + (isInterior(c, dims[i]) ? 1 : 0), 0);
        if (interiorCount > meshdim) continue;
        checkBoardSize(survivingCoords.length + 1);
        boardIdxOf.set(n, survivingCoords.length);
        survivingCoords.push(coords);
        pos.push(coords.map((c, i) => c - (dims[i] - 1) / 2));
    }
    const N = survivingCoords.length;

    const adlist: number[][] = [];
    for (let bi = 0; bi < N; bi++) {
        const coords = survivingCoords[bi];
        const neighbors: number[] = [];
        for (let i = 0; i < k; i++)
            for (const delta of [1, -1]) {
                const nc = coords[i] + delta;
                if (nc < 0 || nc >= dims[i]) continue;
                const ncoords = coords.slice();
                ncoords[i] = nc;
                const nbi = boardIdxOf.get(fullIdx(ncoords));
                if (nbi === undefined) continue; // that neighbor didn't survive the meshdim filter
                neighbors.push(nbi);
            }
        adlist.push(neighbors.sort((a, b) => a - b));
    }
    return fromNeighbors(new Embedding(k, pos), adlist);
}

/**
 * Renders `str` in `fontName` (one of glyphRaster.ts's own BUNDLED_FONT_NAMES, already
 * loaded via loadFont() at app startup - see that file's own "font registry" section) at
 * `hScale`/`vScale` cells-per-em via glyphRaster.ts's own rasterizeString (which does the
 * actual rendering and whose own doc comment, and rasterizeGlyph's, explain these two independent
 * scales and the row/column conventions), then returns the node-induced subgraph of a plain
 * rectangular grid (hypercuboidBoard(2, ...), the same full 4-neighbor lattice rectangularBoard
 * itself builds on) kept exactly where the rendered bitmap is on.
 */
export function stringBoard(str: string, fontName: string, hScale: number, vScale: number): BoardConfig {
    assert(hScale > 0 && vScale > 0, `hScale and vScale must be positive, got hScale=${hScale} vScale=${vScale}`);

    const bitmap = rasterizeString(getFont(fontName), str, hScale, vScale);
    const rows = bitmap.length;
    const totalCols = bitmap[0].length;

    const bc = hypercuboidBoard(2, [totalCols, rows]);
    const kept = new Set<number>();
    for (let row = 0; row < rows; row++)
        for (let col = 0; col < totalCols; col++) {
            if (!bitmap[row][col]) continue;
            // bitmap row 0 is the TOP (see rasterizeString/rasterizeGlyph's own doc comments), but
            // hypercuboidBoard's own y coordinate increases UPWARD on screen (see
            // computeStarPoints's own doc comment on the originY - y*cell screen transform) - so
            // row 0 maps to the LARGEST y index here, not the smallest.
            const y = rows - 1 - row;
            kept.add(col + y * totalCols); // hypercuboidBoard(2, ...)'s own fullIdx == board index (no meshdim culling)
        }
    return nodeInducedSubgraph(bc, kept);
}
