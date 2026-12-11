import { type BoardConfig, assert, Embedding } from '../types.js';
import { checkBoardSize } from '../limits.js';
import { zeroAdj, mergeBoards } from '../topology.js';
import { make } from './config.js';

/** A triangular board with side length `w`. */
export function triangularBoard(w: number): BoardConfig {
    assert(w > 0, `w must be positive, got w=${w}`);
    assert(Number.isSafeInteger(w), "The triangle side length must be an integer.");
    checkBoardSize(w * (w + 1) / 2);
    const rowDist = Math.sqrt(3) / 2;
    const pos: number[][] = [];
    for (let i = 0; i < w; i++) {
        for (let j = 0; j <= i; j++) {
            // x's own average over all rows is already exactly 0 (each row's j-i/2 is symmetric about
            // 0), but y's plain row-index offset i-(w-1)/2 only makes the y-EXTENT symmetric, not the
            // actual average - row i has i+1 points, so bigger (higher-i) rows outweigh smaller ones
            // and pull the mean toward the base. Subtracting 2(w-1)/3 rather than (w-1)/2 recenters on
            // that true average instead (the closed form of sum_i (i+1)*rowDist*(i-2(w-1)/3) / N,
            // N = w(w+1)/2, working out to exactly 0 for every w).
            pos.push([j - i/2, rowDist * (i - 2*(w-1)/3)]);
        }
    }
    const N = w * (w + 1) / 2;
    const adj = zeroAdj(N);
    const idx = (i: number, j: number) => i * (i + 1) / 2 + j;
    for (let i = 0; i < w; i++)
        for (let j = 0; j <= i; j++)
            for (const [di, dj] of [[1,0],[1,1],[0,1],[-1,0],[-1,-1],[0,-1]]) {
                const ni = i+di, nj = j+dj;
                if (ni < 0 || ni >= w || nj < 0 || nj > ni) continue;
                adj[idx(i,j)][idx(ni,nj)] = 1;
            }
    return make(pos, adj);
}

/**
 * A regular polygon with `n` edges, each of length 1: `n` nodes on a circle of radius
 * `1 / (2*sin(pi/n))` (the standard circumradius of a unit-side regular n-gon), at angle
 * `2*pi*k/n` for node `k`, connected in a cycle (node `k` to node `(k+1) mod n`) - same
 * floating-point-coordinate convention already used by triangularBoard's rowDist above.
 */
export function regularPolygonBoard(n: number): BoardConfig {
    assert(n >= 3, `n must be at least 3, got ${n}`);
    checkBoardSize(n);
    const r = 1 / (2 * Math.sin(Math.PI / n));
    const pos: number[][] = [];
    for (let k = 0; k < n; k++) {
        const theta = (2 * Math.PI * k) / n;
        pos.push([r * Math.cos(theta), r * Math.sin(theta)]);
    }
    const adj = zeroAdj(n);
    for (let k = 0; k < n; k++) {
        const next = (k + 1) % n;
        adj[k][next] = 1;
        adj[next][k] = 1;
    }
    return make(pos, adj);
}

/**
 * A star graph: 1 center node (index 0) connected to `n` outer nodes (indices 1..n), each unit
 * distance from the center at angle `2*pi*k/n` - outer nodes are not connected to each other.
 */
export function starBoard(n: number): BoardConfig {
    assert(n >= 1, `n must be at least 1, got ${n}`);
    checkBoardSize(n + 1);
    const pos: number[][] = [[0, 0]];
    for (let k = 0; k < n; k++) {
        const theta = (2 * Math.PI * k) / n;
        pos.push([Math.cos(theta), Math.sin(theta)]);
    }
    const adj = zeroAdj(n + 1);
    for (let k = 1; k <= n; k++) {
        adj[0][k] = 1;
        adj[k][0] = 1;
    }
    return make(pos, adj);
}

/**
 * Recursive core of sierpinskiSimplex(): builds the order-`n` gasket (n >= 1) directly on the given
 * `corners` (length dim+1, one per simplex vertex). n=1 is the literal (dim+1)-node complete graph
 * (every vertex mutually adjacent); n>1 recurses into dim+1 order-(n-1) copies, one "near" each
 * vertex k - copy k's own (dim+1) corners are: corners[k] itself at position k, and the midpoint of
 * corners[k]/corners[j] at every other position j - and glues every pair of copies (a, b) at their
 * shared edge-midpoint corner (copy a's position b == copy b's position a, both mid(a,b)) - the
 * "hole" (the sub-simplex that a *full* subdivision would place at the centroid-ward positions) is
 * simply never built. Returns the built board plus the (possibly-merged) node index of each of its
 * own dim+1 corners, in the same order as the input `corners`, so an outer recursive call can glue
 * onto them in turn.
 *
 * Generalizes what was 3-corner-special-cased code (P0/P1/P2, sub0/sub1/sub2, two explicit merges)
 * to dim+1 corners, dim+1 copies, and dim+1 incremental merges - checked to produce the exact same
 * per-step computation as that special-cased version when corners.length === 3.
 */
function sierpinskiRec(n: number, corners: number[][]): { pos: number[][]; adj: Uint8Array[]; corners: number[] } {
    const k = corners.length; // dim + 1
    if (n === 1) {
        const adj = zeroAdj(k);
        for (let i = 0; i < k; i++)
            for (let j = i + 1; j < k; j++) { adj[i][j] = 1; adj[j][i] = 1; }
        return { pos: corners.map(p => [...p]), adj, corners: corners.map((_, i) => i) };
    }
    const mid = (a: number[], b: number[]) => a.map((v, d) => (v + b[d]) / 2);
    const subs = corners.map((_, k_) =>
        sierpinskiRec(n - 1, corners.map((c, p) => (p === k_ ? corners[k_] : mid(corners[k_], c)))));

    const merges: [[number, number], [number, number]][] = [];
    for (let a = 0; a < k; a++)
        for (let b = a + 1; b < k; b++) merges.push([[a, subs[a].corners[b]], [b, subs[b].corners[a]]]);

    const m = mergeBoards(subs, merges);
    const cornersOut = subs.map((sub, k_) => m.maps[k_][sub.corners[k_]]);

    return { pos: m.pos, adj: m.adj, corners: cornersOut };
}

/**
 * Coordinates of a regular dim-simplex (dim+1 vertices), unit edge length, centroid at the origin,
 * in R^dim. Recursive: a (dim-1)-simplex (by induction, already unit-edge/centroid-at-origin) forms
 * the "base" at height 0 on a fresh axis; an apex sits directly above the base's own centroid, at
 * the height that puts it exactly unit distance from every base vertex (h = sqrt(1 - R^2), where R
 * is a unit-edge (dim-1)-simplex's own circumradius sqrt((dim-1)/(2*dim)) - so h simplifies to
 * sqrt((dim+1)/(2*dim))); the whole (dim+1)-point set is then shifted by -h/(dim+1) on that axis so
 * the overall centroid returns to the origin (every vertex, base or apex, ends up exactly
 * sqrt(dim/(2*(dim+1))) from it - the standard unit-edge dim-simplex circumradius, confirming the
 * construction).
 */
export function regularSimplexCoords(dim: number): number[][] {
    if (dim === 1) return [[-0.5], [0.5]];
    const base = regularSimplexCoords(dim - 1);
    const h = Math.sqrt((dim + 1) / (2 * dim));
    const shift = h / (dim + 1);
    const points = base.map(p => [...p, -shift]);
    points.push([...new Array(dim - 1).fill(0), h - shift]);
    return points;
}

/**
 * The Sierpinski dim-simplex (gasket) of order `n` (n >= 1): n=1 is a unit-edge regular dim-simplex
 * (dim+1 mutually-adjacent nodes, see regularSimplexCoords); for n>1, dim+1 copies of order n-1
 * (each half the linear size) sit at the corners of the outer simplex and are glued at their
 * touching edge-midpoints - see sierpinskiRec for the recursive construction. For dim=1 there is no
 * "hole" to remove (a 1-simplex's only subdivision is its own 2 halves), so this degenerates to a
 * plain, fully-subdivided line of 2^(n-1)+1 nodes - not a fractal at all.
 *
 * The outer simplex is placed symmetric about the origin (regularSimplexCoords' own convention),
 * and since the recursive rule above is itself symmetric under the outer simplex's own (dim+1)!
 * vertex-relabeling symmetry group (relabeling corners and rebuilding reproduces the exact same
 * node-position set), the resulting node set's own centroid always lands exactly on the origin too,
 * for every n - not just the n=1 base case.
 */
export function sierpinskiSimplex(dim: number, n: number): BoardConfig {
    assert(Number.isInteger(dim) && dim >= 1, `dim must be a positive integer, got ${dim}`);
    assert(Number.isInteger(n) && n >= 1, `n must be a positive integer, got ${n}`);

    const scale = 2 ** (n - 1); // unit-edge at n=1, doubling per level
    const corners = regularSimplexCoords(dim).map(p => p.map(v => v * scale));

    const built = sierpinskiRec(n, corners);
    return make(new Embedding(dim, built.pos), built.adj);
}

/**
 * The `meshdim`-skeleton of a regular `dim`-simplex subdivided into a lattice of side length `w`:
 * lattice points are identified by barycentric coordinates `(c_0, ..., c_dim)`, non-negative
 * integers summing to `w - 1`, one per simplex vertex; a point survives (occurs on the board) iff
 * at most `meshdim + 1` of its coordinates are nonzero, i.e. it lies on some face of dimension
 * <= `meshdim` (the face spanned by exactly its nonzero-coordinate vertices) - the same "faces of
 * dimension <= meshdim survive" rule as `hypercuboidBoard`, just expressed in barycentric rather
 * than axis-aligned terms. Two surviving points are adjacent iff their coordinates differ by
 * transferring one unit from one coordinate to another (`c_i -= 1, c_j += 1`) AND the smallest
 * face containing both of them (spanned by the union of their two nonzero-coordinate sets, which
 * is always just `c`'s own nonzero set plus the incoming coordinate `j`) still has dimension
 * <= `meshdim` - both endpoints individually surviving is not enough on its own, since a single
 * transfer can otherwise jump between two different low-dimension faces straight through a
 * higher-dimension one they don't share (e.g. `(1,1,1,0) -> (1,1,0,1)`, two different triangular
 * faces of a subdivided tetrahedron, would wrongly connect directly through the solid interior).
 * Each point embeds as the sum of its coordinates against `regularSimplexCoords(dim)`'s own
 * unit-edge vertex positions, which keeps every lattice edge exactly unit length.
 *
 * `meshdim = dim` (or higher) keeps everything - the full solid simplex, `dim = 2` then matching
 * `triangularBoard(w)` node-for-node. `meshdim = 0` keeps only the `dim + 1` corners (each with a
 * single nonzero coordinate equal to `w - 1`), not adjacent to each other for `w > 1`, same as
 * `hypercuboidBoard`'s own `meshdim = 0` case. `meshdim = dim - 1` is the hollow boundary - every
 * proper face glued at its shared sub-faces, solid interior excluded.
 */
export function simplexBoard(meshdim: number, dim: number, w: number): BoardConfig {
    assert(Number.isInteger(dim) && dim >= 1, `dim must be a positive integer, got ${dim}`);
    assert(Number.isInteger(w) && w >= 1, `w must be a positive integer, got ${w}`);
    assert(Number.isInteger(meshdim) && meshdim >= 0, `meshdim must be a non-negative integer, got ${meshdim}`);
    const m = dim + 1, n = w - 1;

    const allCoords: number[][] = [];
    const build = (prefix: number[], remaining: number) => {
        if (prefix.length === m - 1) { allCoords.push([...prefix, remaining]); return; }
        for (let c = 0; c <= remaining; c++) build([...prefix, c], remaining - c);
    };
    build([], n);

    const corners = regularSimplexCoords(dim);
    const boardIdxOf = new Map<string, number>();
    const survivingCoords: number[][] = [];
    const nonzeroCounts: number[] = [];
    const pos: number[][] = [];
    for (const c of allCoords) {
        const nonzeroCount = c.filter(x => x > 0).length;
        if (nonzeroCount > meshdim + 1) continue;
        boardIdxOf.set(c.join(','), survivingCoords.length);
        survivingCoords.push(c);
        nonzeroCounts.push(nonzeroCount);
        const p = new Array(dim).fill(0);
        for (let i = 0; i < m; i++)
            for (let d = 0; d < dim; d++) p[d] += c[i] * corners[i][d];
        pos.push(p);
    }
    const N = survivingCoords.length;

    const adj = zeroAdj(N);
    for (let bi = 0; bi < N; bi++) {
        const c = survivingCoords[bi];
        for (let i = 0; i < m; i++) {
            if (c[i] === 0) continue;
            for (let j = 0; j < m; j++) {
                if (j === i) continue;
                const extra = c[j] === 0 ? 1 : 0;
                if (nonzeroCounts[bi] + extra > meshdim + 1) continue;
                const nc = c.slice();
                nc[i]--; nc[j]++;
                const nbi = boardIdxOf.get(nc.join(','));
                if (nbi === undefined) continue;
                adj[bi][nbi] = 1;
            }
        }
    }
    return make(new Embedding(dim, pos), adj);
}
