import { type BoardConfig, assert, Embedding, type BoardEdge } from '../types.js';
import { unionFindClasses, zeroAdj } from '../topology.js';
import { make } from './config.js';
import { checkBoardSize } from '../limits.js';
import { convexHullEdges } from '../geometry.js';

/** Glue pairs of nodes in `quot` together. The position of the new node is the average of its predecessors. */
export function quotientBoard(bc: BoardConfig, quot: [number, number][]): BoardConfig {
    const N = bc.N;
    for (const [a, b] of quot)
        assert(a >= 0 && a < N && b >= 0 && b < N, `quot indices [${a}, ${b}] out of bounds for N=${N}`);
    const nodeToNew = unionFindClasses(N, quot);
    const newN = nodeToNew.reduce((m, ni) => Math.max(m, ni + 1), 0);

    // New positions: average of class members, in the natural embedding dimension.
    const embDim = bc.emb.embDim;
    const newPos = Array.from({ length: newN }, () => new Array<number>(embDim).fill(0));
    const cnt = new Array<number>(newN).fill(0);
    for (let i = 0; i < N; i++) {
        const ni = nodeToNew[i];
        for (let k = 0; k < embDim; k++) newPos[ni][k] += bc.emb.pos[i][k];
        cnt[ni]++;
    }
    for (let ni = 0; ni < newN; ni++)
        for (let k = 0; k < embDim; k++) newPos[ni][k] /= cnt[ni];

    // New adjacency: adjacent if any pair across the two classes was adjacent
    const newAdj = zeroAdj(newN);
    for (let i = 0; i < N; i++) {
        for (let j = 0; j < N; j++) {
            if (!bc.adj[i][j]) continue;
            const ni = nodeToNew[i], nj = nodeToNew[j];
            if (ni !== nj) newAdj[ni][nj] = 1;
        }
    }
    return make(new Embedding(embDim, newPos), newAdj);
}

/**
 * Splits every edge of `bc` into `splitN` unit-length sub-edges, inserting `splitN-1` evenly-spaced
 * new nodes along each original edge. Original node positions are scaled by `splitN` first, so -
 * same as every board-generating function in this file - every sub-edge ends up exactly unit length.
 */
export function edgeSplit(bc: BoardConfig, splitN: number): BoardConfig {
    assert(Number.isSafeInteger(splitN) && splitN >= 1, `splitN must be a positive integer, got ${splitN}`);
    const edgesCount = bc.adlist.reduce((sum, neighbors) => sum + neighbors.length, 0) / 2;
    checkBoardSize(bc.N + edgesCount * (splitN - 1));
    const N = bc.N;
    const embDim = bc.emb.embDim;
    const pos: number[][] = bc.emb.pos.map(p => p.map(v => v * splitN));
    const edges: [number, number][] = [];
    for (let i = 0; i < N; i++)
        for (let j = i + 1; j < N; j++) {
            if (!bc.adj[i][j]) continue;
            let prev = i;
            for (let k = 1; k < splitN; k++) {
                const t = k / splitN;
                const idx = pos.length;
                pos.push(pos[i].map((v, d) => v + (pos[j][d] - v) * t));
                edges.push([prev, idx]);
                prev = idx;
            }
            edges.push([prev, j]);
        }

    const adj = zeroAdj(pos.length);
    for (const [a, b] of edges) { adj[a][b] = 1; adj[b][a] = 1; }
    return make(new Embedding(embDim, pos), adj);
}

/**
 * Rectifies `bc`: one new node per original edge, at that edge's midpoint (original node positions
 * are doubled first, same trick as `edgeSplit`, so the midpoint `(pos2[i]+pos2[j])/2` is exact).
 *
 * Two new nodes (midpoints of edges incident to a shared original node `v`) are connected iff their
 * edges are angularly adjacent around `v`: take `X`, the set of midpoints of edges incident to `v`;
 * subtract `v`'s own position from each and normalize to unit length; the pair is connected iff its
 * two normalized directions are joined by an edge on the convex hull of all of `v`'s directions (see
 * `geometry.ts`'s `convexHullEdges`). This is what correctly excludes, say, the two diagonal
 * pairs at a degree-4 grid vertex - only the four "consecutive" directions around `v` get connected.
 */
export function rectify(bc: BoardConfig): BoardConfig {
    const N = bc.N;
    const embDim = bc.emb.embDim;
    const pos2 = bc.emb.pos.map(p => p.map(v => v * 2));

    // One new node per original edge (i<j), at the midpoint.
    const edgeIdx = new Map<string, number>(); // "i,j" (i<j) -> new node index
    const pos: number[][] = [];
    for (let i = 0; i < N; i++)
        for (let j = i + 1; j < N; j++) {
            if (!bc.adj[i][j]) continue;
            edgeIdx.set(`${i},${j}`, pos.length);
            pos.push(pos2[i].map((v, k) => (v + pos2[j][k]) / 2));
        }

    // Edges incident to each original node, as [midpoint node index] lists.
    const incident: number[][] = Array.from({ length: N }, () => []);
    for (const [key, idx] of edgeIdx) {
        const [i, j] = key.split(',').map(Number);
        incident[i].push(idx);
        incident[j].push(idx);
    }

    const adj = zeroAdj(pos.length);
    for (let v = 0; v < N; v++) {
        const mids = incident[v];
        if (mids.length < 2) continue;
        const dirs = mids.map(midIdx => {
            // pos[midIdx] is at the doubled scale (see pos2 above), so subtract pos2[v] (not
            // bc.emb.pos[v]) to get a consistently-scaled direction vector - normalizing removes
            // the scale either way, but mixing scales here would give the wrong direction entirely.
            const d = pos[midIdx].map((val, k) => val - pos2[v][k]);
            const len = Math.sqrt(d.reduce((s, x) => s + x * x, 0));
            return d.map(x => x / len);
        });
        for (const [a, b] of convexHullEdges(dirs)) {
            adj[mids[a]][mids[b]] = 1;
            adj[mids[b]][mids[a]] = 1;
        }
    }

    return make(new Embedding(embDim, pos), adj);
}

/**
 * Truncates `bc`: two new nodes per original edge (i<j), one near each endpoint, replacing every
 * original vertex `v` with a small polygon connecting the near-`v` points of `v`'s own incident
 * edges - the same convex-hull-of-directions ring construction `rectify` above uses for its own
 * midpoints (see its own doc comment), just applied to the near-`v` points here instead of a single
 * shared midpoint. The two near-points of an original edge `(i,j)` are themselves connected too,
 * forming that edge's own (shortened) middle segment.
 *
 * Every one of `v`'s own near-points sits at the SAME fraction `t_v` of the way along its own edge
 * (`t_v <= 0.5`, i.e. always within the "near half" closer to `v`) - `t_v` is chosen so that,
 * locally at `v`: the minimal (over `v`'s own edges) distance from a near-`v` point to its own
 * edge's midpoint equals half the minimal (over `v`'s own convex-hull ring edges) distance between
 * two ring-adjacent near-`v` points. Since every near-`v` point is `v + t_v*(u-v)` for its own edge
 * `(v,u)`:
 * - distance to that edge's own midpoint is `(0.5 - t_v) * |u-v|`, minimized over `v`'s edges by
 *   picking `v`'s own shortest incident edge length (`minL`);
 * - distance between two ring-adjacent near-`v` points on edges `(v,u1)`/`(v,u2)` is
 *   `t_v * |(u1-v)-(u2-v)|` (`t_v` factors out identically, since it's the same for every edge at
 *   `v`), minimized over `v`'s own ring edges (`minD`, a fixed geometric quantity independent of
 *   `t_v`).
 *
 * Setting `(0.5-t_v)*minL = 0.5*t_v*minD` and solving gives `t_v = minL / (2*minL + minD)`. A
 * vertex with no ring edges (degree < 2) has no such constraint to solve - `t_v` there defaults to
 * `0.5`, i.e. its near-point(s) sit at the edge midpoint, same as `rectify` would place them.
 *
 * Finally, the whole board is scaled by `1 / (1 - 2*maxPortion)`, `maxPortion` being the largest
 * `t_v` over every vertex with a real (non-fallback) value, i.e. degree >= 2 - a degree-0 or
 * degree-1 vertex's own unused `0.5` fallback is excluded, or a single pendant edge anywhere in
 * the board would force `maxPortion` to exactly `0.5` and the scale factor to a division by zero.
 * The shrunk middle segment of an edge `(i,j)` has length `|i-j| * (1 - t_i - t_j)`, so
 * `1 - 2*maxPortion` is a lower bound on that factor for every edge between two degree->=2
 * vertices (since `t_i, t_j <= maxPortion` there); scaling by its reciprocal keeps every such
 * shrunk segment at least as long as the original edge it came from.
 */
export function truncate(bc: BoardConfig): BoardConfig {
    const N = bc.N;
    const embDim = bc.emb.embDim;
    const pos = bc.emb.pos;

    // Edges incident to each original node v, as {u, vec, len} triples - vec is u's position minus
    // v's (so always points away from v along that edge), len its length.
    const incident: { u: number; vec: number[]; len: number }[][] = Array.from({ length: N }, () => []);
    const edges: [number, number][] = [];
    for (let i = 0; i < N; i++)
        for (let j = i + 1; j < N; j++) {
            if (!bc.adj[i][j]) continue;
            edges.push([i, j]);
            const vecJ = pos[j].map((v, k) => v - pos[i][k]);
            const len = Math.sqrt(vecJ.reduce((s, x) => s + x * x, 0));
            incident[i].push({ u: j, vec: vecJ, len });
            incident[j].push({ u: i, vec: vecJ.map(x => -x), len });
        }

    // Per-node fraction t[v] (see this function's own doc comment for the derivation) and its own
    // convex-hull ring pairs (indices into incident[v], same convention as rectify's own `mids`).
    const t: number[] = new Array(N).fill(0.5);
    const ringPairsOf: [number, number][][] = Array.from({ length: N }, () => []);
    for (let v = 0; v < N; v++) {
        const own = incident[v];
        if (own.length < 2) continue;
        const dirs = own.map(e => e.vec.map(x => x / e.len));
        const ringPairs = convexHullEdges(dirs);
        ringPairsOf[v] = ringPairs;
        if (ringPairs.length === 0) continue;
        const minL = Math.min(...own.map(e => e.len));
        const minD = Math.min(...ringPairs.map(([a, b]) =>
            Math.sqrt(own[a].vec.reduce((s, x, k) => s + (x - own[b].vec[k]) ** 2, 0))));
        t[v] = minL / (2 * minL + minD);
    }

    // Two new nodes per original edge (i<j): nearI (near i, at fraction t[i]) and nearJ (near j).
    const nearIdx = new Map<string, [number, number]>(); // "i,j" (i<j) -> [nearI idx, nearJ idx]
    const posOut: number[][] = [];
    for (const [i, j] of edges) {
        const nearI = pos[i].map((v, k) => v + t[i] * (pos[j][k] - v));
        const nearJ = pos[j].map((v, k) => v + t[j] * (pos[i][k] - v));
        nearIdx.set(`${i},${j}`, [posOut.length, posOut.length + 1]);
        posOut.push(nearI, nearJ);
    }

    const adj = zeroAdj(posOut.length);
    // Shrunk original edges: connect the two near-points of each original edge.
    for (const [i, j] of edges) {
        const [idxI, idxJ] = nearIdx.get(`${i},${j}`)!;
        adj[idxI][idxJ] = 1;
        adj[idxJ][idxI] = 1;
    }
    // Vertex rings: connect hull-adjacent near-v points around each original vertex.
    for (let v = 0; v < N; v++) {
        const own = incident[v];
        const nearAt = own.map(e => {
            const key = v < e.u ? `${v},${e.u}` : `${e.u},${v}`;
            const [idxI, idxJ] = nearIdx.get(key)!;
            return v < e.u ? idxI : idxJ;
        });
        for (const [a, b] of ringPairsOf[v]) {
            adj[nearAt[a]][nearAt[b]] = 1;
            adj[nearAt[b]][nearAt[a]] = 1;
        }
    }

    // Scale so every shrunk edge segment ends up at least as long as its original edge (see this
    // function's own doc comment) - maxPortion only considers vertices with a real (non-fallback)
    // t[v], i.e. degree >= 2; a degree-0 or degree-1 vertex's own unused 0.5 fallback must not
    // count, or a single pendant edge anywhere in the board would force maxPortion to exactly 0.5
    // and blow the scale factor up to a division by zero.
    let maxPortion = -Infinity;
    for (let v = 0; v < N; v++) if (incident[v].length >= 2) maxPortion = Math.max(maxPortion, t[v]);
    const scale = 1 / (1 - 2 * maxPortion);
    const posScaled = posOut.map(p => p.map(x => x * scale));

    return make(new Embedding(embDim, posScaled), adj);
}

/**
 * Merges every pair of nodes whose Euclidean distance (in the natural embedding dimension) is
 * strictly less than `dist` into a single node, via quotientBoard. Closeness is transitive under
 * quotientBoard's union-find, so a chain of nodes each within `dist` of the next all collapse into
 * one node, not just each individual close pair.
 */
export function mergeClose(bc: BoardConfig, dist: number): BoardConfig {
    assert(dist > 0, `dist must be positive, got ${dist}`);
    const dist2 = dist * dist;
    const quot: [number, number][] = [];
    for (let i = 0; i < bc.N; i++)
        for (let j = i + 1; j < bc.N; j++) {
            const d2 = bc.emb.pos[i].reduce((s, v, k) => s + (v - bc.emb.pos[j][k]) ** 2, 0);
            if (d2 < dist2) quot.push([i, j]);
        }
    return quotientBoard(bc, quot);
}

/**
 * The subgraph induced by `nodes`: keeps only the given nodes - compacted to a fresh 0..k-1 index
 * range, in ascending original-index order, positions/embDim otherwise untouched - with two
 * surviving nodes adjacent iff they were already adjacent in `bc`. Unlike quotientBoard/mergeClose,
 * nothing is merged or repositioned; a non-kept node's own incident edges are simply dropped along
 * with it. `nodes` is typically `selectNode(bc.adj, bc.emb.pos, sel)`'s own result (see
 * applyModifier's own NodeInducedSubgraph case) but is taken directly here - a plain Set<number>,
 * not a Selector - so any already-computed node set can be used, not just one selector's own result.
 */
export function nodeInducedSubgraph(bc: BoardConfig, nodes: Set<number>): BoardConfig {
    const kept: number[] = [];
    for (let i = 0; i < bc.N; i++) if (nodes.has(i)) kept.push(i);

    const pos = kept.map(i => bc.emb.pos[i]);
    const adj = zeroAdj(kept.length);
    for (let a = 0; a < kept.length; a++)
        for (let b = a + 1; b < kept.length; b++)
            if (bc.adj[kept[a]][kept[b]]) { adj[a][b] = 1; adj[b][a] = 1; }

    return make(new Embedding(bc.emb.embDim, pos), adj);
}

// Shared by edgeInducedSubgraph/nodeEdgeInducedSubgraph below - both keep exactly `edges` (plus
// whatever `initiallyTouched` already seeds `touched` with) and every node either touches, compacted
// to a fresh 0..k-1 index range in ascending original-index order; positions/embDim untouched. Only
// `edges` ever contributes adjacency - a node reachable solely via `initiallyTouched` (not itself
// incident to any kept edge) survives as an isolated node.
function inducedSubgraphFromEdges(bc: BoardConfig, initiallyTouched: Set<number>, edges: BoardEdge[]): BoardConfig {
    const touched = initiallyTouched;
    for (const e of edges) { touched.add(e.n1); touched.add(e.n2); }
    const kept: number[] = [];
    for (let i = 0; i < bc.N; i++) if (touched.has(i)) kept.push(i);
    const newIdx = new Map<number, number>(kept.map((orig, idx) => [orig, idx]));

    const pos = kept.map(i => bc.emb.pos[i]);
    const adj = zeroAdj(kept.length);
    for (const e of edges) {
        const a = newIdx.get(e.n1)!, b = newIdx.get(e.n2)!;
        adj[a][b] = 1;
        adj[b][a] = 1;
    }

    return make(new Embedding(bc.emb.embDim, pos), adj);
}

/**
 * The subgraph induced by `edges`: keeps only the given edges, and only the nodes touched by at
 * least one of them - compacted to a fresh 0..k-1 index range, in ascending original-index order,
 * positions/embDim otherwise untouched (see inducedSubgraphFromEdges above). Unlike
 * nodeInducedSubgraph (which keeps every original edge between two surviving nodes, since it starts
 * from a node selection), this keeps exactly the given edges themselves - the standard graph-theory
 * distinction between a node-induced and an edge-induced subgraph - so a node with no kept incident
 * edge doesn't survive at all, even if it's adjacent to other surviving nodes via a non-kept edge.
 * `edges` is typically `selectEdge(bc.adj, bc.emb.pos, sel)`'s own result (see applyModifier's own
 * EdgeInducedSubgraph case) but is taken directly here - a plain BoardEdge[], not a Selector - so any
 * already-computed edge list can be used, not just one selector's own result.
 */
export function edgeInducedSubgraph(bc: BoardConfig, edges: BoardEdge[]): BoardConfig {
    return inducedSubgraphFromEdges(bc, new Set<number>(), edges);
}

/**
 * Same as edgeInducedSubgraph, but `nodes` also survives - unioned into the kept-node set before
 * compacting, same ascending-original-index order; only `edges` still ever contributes adjacency.
 * Used by builtins/products.ts's own `psBaseNE` (a ProdSelector variant, not a BoardModifier - unlike
 * nodeInducedSubgraph/edgeInducedSubgraph, this has no separate `applyModifier` case of its own).
 */
export function nodeEdgeInducedSubgraph(
    bc: BoardConfig, nodes: Set<number>, edges: BoardEdge[],
): BoardConfig {
    return inducedSubgraphFromEdges(bc, new Set<number>(nodes), edges);
}

/** Multiplies every node's natural-dimension position by `factor` - adjacency/embDim untouched. */
export function scaleBoard(bc: BoardConfig, factor: number): BoardConfig {
    const pos = bc.emb.pos.map(p => p.map(v => v * factor));
    return make(new Embedding(bc.emb.embDim, pos), bc.adj);
}

/**
 * The Cartesian (box) product of two board configs: N = `bc1.N * bc2.N`, one new node per pair
 * `(i, j)` (`i` from `bc1`, `j` from `bc2`), at the concatenated natural position
 * `[...bc1.emb.pos[i], ...bc2.emb.pos[j]]` (embDim = `bc1.emb.embDim + bc2.emb.embDim`). `(i, j)` is
 * adjacent to `(i2, j2)` iff exactly one of:
 *   - `i === i2` and `j` is adjacent to `j2` in `bc2`
 *   - `j === j2` and `i` is adjacent to `i2` in `bc1`
 * (the standard graph Cartesian product - e.g. `cubeLatticeBoard(w, h, d)` is, up to embedding, the
 * product of three path graphs).
 */
export function product(bc1: BoardConfig, bc2: BoardConfig): BoardConfig {
    const N1 = bc1.N, N2 = bc2.N;
    checkBoardSize(N1 * N2);
    const embDim = bc1.emb.embDim + bc2.emb.embDim;
    const idx = (i: number, j: number) => i * N2 + j;

    const pos: number[][] = [];
    for (let i = 0; i < N1; i++)
        for (let j = 0; j < N2; j++)
            pos.push([...bc1.emb.pos[i], ...bc2.emb.pos[j]]);

    const adj = zeroAdj(N1 * N2);
    for (let i = 0; i < N1; i++)
        for (let j = 0; j < N2; j++) {
            for (let i2 = 0; i2 < N1; i2++)
                if (bc1.adj[i][i2]) adj[idx(i, j)][idx(i2, j)] = 1;
            for (let j2 = 0; j2 < N2; j2++)
                if (bc2.adj[j][j2]) adj[idx(i, j)][idx(i, j2)] = 1;
        }

    return make(new Embedding(embDim, pos), adj);
}
