import { type BoardConfig, assert, Embedding } from '../types.js';
import { simplexBoard, regularSimplexCoords } from './simplexes.js';
import { zeroAdj } from '../topology.js';
import { make } from './config.js';
import { checkBoardSize } from '../limits.js';

/**
 * A regular tetrahedron: 4 vertices, all mutually adjacent (K4), 6 unit-length edges. A
 * side-length-w subdivision of its 4 triangular faces is no longer built in here directly - apply
 * the `triangleForm(w)` modifier afterward instead (findSimplices(adj, 2) finds exactly its 4
 * faces on this board, since every 3-subset of K4's vertices is a triangle).
 */
export function tetrahedronBoard(): BoardConfig {
    return simplexBoard(3, 3, 2);
}

/**
 * A diamond cubic board: the diamond crystal lattice (uniform tetrahedral 4-coordination
 * throughout), overall shaped like a regular tetrahedron of side length `w`. Built directly (not via
 * simplexBoard/genericLocalReplace's own general machinery) from the same barycentric-coordinate
 * lattice those would produce - every (c0, c1, c2, c3), each >= 0, summing to `n = w - 1`, is one
 * lattice point - by adding one hub per "up" unit tetrahedron: a point p = (c0, c1, c2, c3) summing
 * to n - 1 (one less than a real lattice point's own sum) names one, its own 4 corners being p plus
 * each of the 4 standard basis vectors in turn (p+e0, p+e1, p+e2, p+e3 - each a real lattice point).
 * Each gets one new hub node, connected to all 4 corners.
 *
 * The "reverse-oriented" ("down") unit tetrahedra - the other family this same lattice decomposes
 * into - get no hub of their own and aren't otherwise treated specially; they don't need to be, since
 * every original edge of the lattice already belongs to SOME up-tetrahedron (for any edge A -> B
 * formed by transferring 1 unit from coordinate i to coordinate j, p = A - e_i is always a valid
 * up-tetrahedron base point containing both A and B as 2 of its own 4 corners) - so once every
 * up-tetrahedron's own corners are connected only through their shared hub instead of directly, NO
 * original edge survives anywhere, down-tetrahedra's own included. Every interior lattice point ends
 * up bonded to exactly the 4 up-tetrahedra hubs it's a corner of - true diamond cubic's own uniform
 * tetrahedral coordination; every hub has degree exactly 4 by construction. Boundary points simply
 * belong to fewer up-tetrahedra (never more), so they end up with fewer bonds, never more than 4.
 *
 * Every hub-to-corner bond is the board's own actual edge (see above - no original lattice edge
 * survives), so those - not the tiny unit tetrahedra's own edges - are what get scaled to unit
 * length: a hub sits at its own up-tetrahedron's centroid, at distance sqrt(3/8) from each corner
 * for a unit-edge-length tetrahedron (which every up-tetrahedron already is, before scaling, being
 * exactly one lattice unit cell), so every position is scaled by the inverse, sqrt(8/3), at the end.
 */
export function diamondCubicBoard(w: number): BoardConfig {
    assert(Number.isInteger(w) && w >= 1, `w must be a positive integer, got ${w}`);
    const n = w - 1;
    const corners = regularSimplexCoords(3);
    const latticePos = (c0: number, c1: number, c2: number, c3: number): number[] =>
        corners[0].map((_, d) => c0 * corners[0][d] + c1 * corners[1][d] + c2 * corners[2][d] + c3 * corners[3][d]);

    // Every (c0, c1, c2) with c0 + c1 + c2 <= n names one lattice point (c3 = n - c0 - c1 - c2,
    // always implied by n rather than tracked separately below).
    const nodeIdx = new Map<string, number>();
    const pos: number[][] = [];
    for (let c0 = 0; c0 <= n; c0++)
        for (let c1 = 0; c1 <= n - c0; c1++)
            for (let c2 = 0; c2 <= n - c0 - c1; c2++) {
                nodeIdx.set(`${c0},${c1},${c2}`, pos.length);
                pos.push(latticePos(c0, c1, c2, n - c0 - c1 - c2));
            }
    const node = (c0: number, c1: number, c2: number): number => nodeIdx.get(`${c0},${c1},${c2}`)!;

    const edges: [number, number][] = [];

    // One hub per up-tetrahedron - see this function's own doc comment. No down-tetrahedron loop:
    // their own edges never survive regardless (see above), so there's nothing left for one to add.
    for (let c0 = 0; c0 <= n - 1; c0++)
        for (let c1 = 0; c1 <= n - 1 - c0; c1++)
            for (let c2 = 0; c2 <= n - 1 - c0 - c1; c2++) {
                const corner = [node(c0 + 1, c1, c2), node(c0, c1 + 1, c2), node(c0, c1, c2 + 1), node(c0, c1, c2)];
                const hub = pos.length;
                pos.push(pos[corner[0]].map((_, d) => corner.reduce((s, v) => s + pos[v][d], 0) / 4));
                for (const c of corner) edges.push([hub, c]);
            }

    const totalN = pos.length;
    const adj = zeroAdj(totalN);
    for (const [a, b] of edges) {
        adj[a][b] = 1;
        adj[b][a] = 1;
    }
    // Scales every position so the board's own actual edges (hub-to-corner bonds) end up unit
    // length - see this function's own doc comment for the sqrt(8/3) derivation.
    const scale = Math.sqrt(8 / 3);
    return make(new Embedding(3, pos.map(p => p.map(x => x * scale))), adj);
}

/**
 * A regular octahedron: the `n=3` case of `orthoplexBoard()` (see its own doc comment for the
 * general construction) - 6 vertices, 12 unit-length edges, 8 triangular faces. A side-length-w
 * subdivision of its 8 triangular faces can be applied via the `triangleForm(w)` modifier
 * afterward (findSimplices(adj, 2) finds exactly its 8 faces).
 */
export function octahedronBoard(): BoardConfig {
    return orthoplexBoard(3);
}

/**
 * The n-dimensional orthoplex (cross-polytope): 2n vertices at `+-scale` along each axis
 * (pre-scaled so edges come out exactly 1 - the raw distance between two non-antipodal vertices is
 * `sqrt(2)`). Each vertex connects to every other vertex except its own antipode (the one
 * differing only by a sign flip) - vertex `2k` and `2k+1` (the `+-scale` points on axis `k`) are
 * always antipodal pairs, by construction. `n=1` is the degenerate case of 2 isolated nodes: its
 * only other vertex is its own antipode, so nothing is left to connect it to. `n=3` is the regular
 * octahedron (see `octahedronBoard()` above).
 */
export function orthoplexBoard(n: number): BoardConfig {
    assert(n >= 1, `n must be at least 1, got ${n}`);
    const edgeScale = 1 / Math.sqrt(2);
    const pos: number[][] = [];
    for (let k = 0; k < n; k++) {
        const plus = new Array(n).fill(0), minus = new Array(n).fill(0);
        plus[k] = edgeScale;
        minus[k] = -edgeScale;
        pos.push(plus, minus);
    }

    const N = 2 * n;
    const adj = zeroAdj(N);
    const antipode = (i: number) => i % 2 === 0 ? i + 1 : i - 1;
    for (let i = 0; i < N; i++)
        for (let j = 0; j < N; j++)
            if (i !== j && j !== antipode(i)) adj[i][j] = 1;

    return make(new Embedding(n, pos), adj);
}

/**
 * The 24-cell (icositetrachoron): the regular 4-dimensional polytope with 24 vertices, 96
 * unit-length edges, 96 triangular faces and 24 octahedral cells - the unique self-dual regular
 * 4-polytope, with no 3-dimensional analog. Vertices are every point in R^4 with exactly two
 * coordinates equal to `+-1` (any of the `C(4,2) = 6` axis pairs, either of the 4 sign
 * combinations - the D4 root system, 24 points total), pre-scaled by `edgeScale = 1/sqrt(2)` so
 * adjacent vertices come out exactly unit distance apart. Two vertices are adjacent iff their raw
 * (pre-scale) dot product is 1 (raw squared distance 2, matching the unit-scaled edge length) -
 * every vertex works out to exactly 8 such neighbors (`24*8/2 = 96` edges, matching the known edge
 * count).
 */
export function reg24CellBoard(): BoardConfig {
    const edgeScale = 1 / Math.sqrt(2);
    const raw: number[][] = [];
    for (let i = 0; i < 4; i++)
        for (let j = i + 1; j < 4; j++)
            for (const si of [1, -1])
                for (const sj of [1, -1]) {
                    const v = [0, 0, 0, 0];
                    v[i] = si;
                    v[j] = sj;
                    raw.push(v);
                }

    const N = raw.length;
    const pos = raw.map(v => v.map(x => x * edgeScale));

    const adj = zeroAdj(N);
    for (let a = 0; a < N; a++)
        for (let b = a + 1; b < N; b++) {
            const dot = raw[a].reduce((s, x, k) => s + x * raw[b][k], 0);
            if (dot === 1) { adj[a][b] = 1; adj[b][a] = 1; }
        }

    return make(new Embedding(4, pos), adj);
}

// Shared by reg120CellBoard/reg600CellBoard below - both build their own raw (pre-scale) vertex set
// as every sign-flipped variant of a small number of permutation families (some restricted to EVEN
// permutations only - see each function's own doc comment for which, and why), then connect every
// pair at exactly the resulting point set's own minimal nonzero pairwise distance.
function permsOf(arr: number[]): number[][] {
    if (arr.length <= 1) return [arr.slice()];
    const out: number[][] = [];
    for (let i = 0; i < arr.length; i++) {
        const rest = arr.slice(0, i).concat(arr.slice(i + 1));
        for (const p of permsOf(rest)) out.push([arr[i], ...p]);
    }
    return out;
}

function evenPermsOf(arr: number[]): number[][] {
    // Permute an index array (rather than arr's own values directly) so parity is well-defined
    // even when arr has repeated magnitudes - not needed by the families this is actually called
    // with below (all 4 values distinct in each), but keeps the helper correct in general.
    const idxPerms = permsOf(arr.map((_, i) => i));
    return idxPerms
        .filter(p => {
            let inversions = 0;
            for (let i = 0; i < p.length; i++)
                for (let j = i + 1; j < p.length; j++)
                    if (p[i] > p[j]) inversions++;
            return inversions % 2 === 0;
        })
        .map(p => p.map(i => arr[i]));
}

function signVariants(v: number[]): number[][] {
    const nonzero: number[] = [];
    v.forEach((x, i) => { if (x !== 0) nonzero.push(i); });
    const k = nonzero.length;
    const out: number[][] = [];
    for (let mask = 0; mask < (1 << k); mask++) {
        const w = v.slice();
        for (let b = 0; b < k; b++) if (mask & (1 << b)) w[nonzero[b]] = -w[nonzero[b]];
        out.push(w);
    }
    return out;
}

// The deduplicated (by rounded-coordinate key) union of every sign variant of every permutation in
// each of `permGroups` - shared by reg120CellBoard/reg600CellBoard's own raw vertex construction.
function signedPermutationVertices(permGroups: number[][][]): number[][] {
    const raw: number[][] = [];
    const seen = new Set<string>();
    for (const perms of permGroups)
        for (const p of perms)
            for (const s of signVariants(p)) {
                const key = s.map(x => x.toFixed(2)).join(',');
                if (!seen.has(key)) { seen.add(key); raw.push(s); }
            }
    return raw;
}

// Connects every pair of `raw` vertices whose squared distance matches `edgeDist2` (within a small
// numeric tolerance) - shared by reg120CellBoard/reg600CellBoard's own adjacency construction (see
// each function's own doc comment for its own edgeDist2 derivation).
function adjacencyAtDistance(raw: number[][], edgeDist2: number): Uint8Array[] {
    const N = raw.length;
    const adj = zeroAdj(N);
    const EPS = 1e-6;
    for (let a = 0; a < N; a++)
        for (let b = a + 1; b < N; b++) {
            const d2 = raw[a].reduce((s, x, k) => s + (x - raw[b][k]) ** 2, 0);
            if (Math.abs(d2 - edgeDist2) < EPS) { adj[a][b] = 1; adj[b][a] = 1; }
        }
    return adj;
}

/**
 * The 120-cell (hecatonicosachoron): the regular 4-dimensional polytope with 600 vertices, 1200
 * unit-length edges, 720 pentagonal faces and 120 dodecahedral cells - dual to the 600-cell. Raw
 * (pre-scale) vertex coordinates, all at distance `sqrt(8)` from the origin, come from 7 families
 * (`phi` = the golden ratio; `1/phi = phi-1`, `1/phi^2 = 2-phi`, `phi^2 = phi+1`) - the first 4 are
 * every signed arrangement of a 4-value multiset (duplicate-magnitude entries collapse a full
 * permutation set down to fewer distinct position-arrangements), the last 3 only the *even* signed
 * permutations (half of every arrangement, selected by permutation parity on distinct positions,
 * since all 4 values in those 3 families are themselves distinct):
 * - `(0, 0, 2, 2)` - 24 signed arrangements
 * - `(phi, phi, phi, 1/phi^2)` - 64
 * - `(1, 1, 1, sqrt(5))` - 64
 * - `(1/phi, 1/phi, 1/phi, phi^2)` - 64
 * - even permutations of `(0, 1/phi, phi, sqrt(5))` - 96
 * - even permutations of `(0, 1/phi^2, 1, phi^2)` - 96
 * - even permutations of `(1/phi, 1, phi, 2)` - 192
 *
 * (24+64+64+64+96+96+192 = 600, matching the known vertex count.) Two vertices are adjacent iff
 * their raw squared distance is `(3 - sqrt(5))^2` - verified numerically (not just asserted) as the
 * correct edge threshold: it's the minimum nonzero pairwise distance among these 600 points, and
 * cutting there gives exactly 1200 edges with every vertex at degree 4, matching the 120-cell's
 * known edge count and vertex figure. Final positions are scaled by `edgeScale = 1/(3-sqrt(5))` so
 * edges come out exactly unit length.
 */
export function reg120CellBoard(): BoardConfig {
    const PHI = (1 + Math.sqrt(5)) / 2;
    const PHI2 = PHI * PHI;
    const IPHI = 1 / PHI;
    const IPHI2 = 1 / (PHI * PHI);
    const SQRT5 = Math.sqrt(5);
    const edgeScale = 1 / (3 - Math.sqrt(5));

    const raw = signedPermutationVertices([
        permsOf([0, 0, 2, 2]),
        permsOf([PHI, PHI, PHI, IPHI2]),
        permsOf([1, 1, 1, SQRT5]),
        permsOf([IPHI, IPHI, IPHI, PHI2]),
        evenPermsOf([0, IPHI, PHI, SQRT5]),
        evenPermsOf([0, IPHI2, 1, PHI2]),
        evenPermsOf([IPHI, 1, PHI, 2]),
    ]);
    const pos = raw.map(v => v.map(x => x * edgeScale));
    const adj = adjacencyAtDistance(raw, (3 - Math.sqrt(5)) ** 2);
    return make(new Embedding(4, pos), adj);
}

/**
 * The 600-cell: the regular 4-dimensional polytope with 120 vertices, 720 unit-length edges, 1200
 * triangular faces and 600 tetrahedral cells - dual to the 120-cell. Raw (pre-scale) vertex
 * coordinates, all at distance 2 from the origin, come from 3 families (`phi` = the golden ratio,
 * `1/phi = phi-1`):
 * - `(0, 0, 0, 2)` - 8 signed arrangements (the first 8+16=24 vertices, combined with the next
 *   family, form an inscribed `reg24CellBoard()`)
 * - `(1, 1, 1, 1)` - 16 signed arrangements
 * - even permutations of `(phi, 1, 1/phi, 0)` - 96 (these form an inscribed "snub 24-cell")
 *
 * (8+16+96 = 120, matching the known vertex count.) Two vertices are adjacent iff their raw squared
 * distance is `(2/phi)^2` - verified numerically (not just asserted) as the correct edge threshold:
 * it's the minimum nonzero pairwise distance among these 120 points, and cutting there gives
 * exactly 720 edges with every vertex at degree 12 (a regular icosahedron's own vertex count,
 * matching the 600-cell's icosahedral vertex figure). Final positions are scaled by
 * `edgeScale = phi/2` so edges come out exactly unit length.
 */
export function reg600CellBoard(): BoardConfig {
    const PHI = (1 + Math.sqrt(5)) / 2;
    const IPHI = 1 / PHI;
    const edgeScale = PHI / 2;

    const raw = signedPermutationVertices([
        permsOf([0, 0, 0, 2]),
        permsOf([1, 1, 1, 1]),
        evenPermsOf([PHI, 1, IPHI, 0]),
    ]);
    const pos = raw.map(v => v.map(x => x * edgeScale));
    const adj = adjacencyAtDistance(raw, (2 / PHI) ** 2);
    return make(new Embedding(4, pos), adj);
}

/**
 * A uniform n-gonal antiprism: 2n vertices - a "top" n-gon (`k = 0..n-1`) at height `+h`, angle
 * `2*pi*k/n`, and a "bottom" n-gon at height `-h`, angle `2*pi*k/n + pi/n` (rotated by half a step
 * relative to the top) - joined by 2n unit-length "slant" edges (top vertex `k` to bottom vertices
 * `k` and `k-1 mod n`, its two nearest bottom neighbors), forming 2n triangles around the belt, in
 * addition to the top/bottom n-gon rings themselves.
 *
 * Both `R` (the n-gon circumradius) and `h` are chosen so every edge - n-gon and slant alike - comes
 * out exactly unit length: `R = 1/(2*sin(pi/n))` makes the n-gon's own edges (a chord subtending
 * angle `2*pi/n`) unit length, the same formula and reasoning as regularPolygonBoard()'s own. A
 * slant edge's own squared length is `(2*R*sin(pi/(2n)))^2 + (2h)^2` (a chord subtending the smaller
 * angle `pi/n` between a top vertex and its nearest bottom neighbor, combined with their height
 * difference `2h`, via the standard "chord + height" distance decomposition for two points on
 * parallel circles) - setting that equal to 1 and solving for `h` gives
 * `h = 0.5*sqrt(1 - 4*R^2*sin^2(pi/(2n)))`. Verified numerically (every edge exactly unit length) for
 * n=3..12.
 *
 * `n=3` is geometrically the regular octahedron (see octahedronBoard()) - every face, including the
 * two "triangular" top/bottom rings, ends up unit-edge - though this function always keeps the two
 * n-gon rings as their own dedicated faces rather than special-casing `n=3` to match
 * orthoplexBoard()'s own vertex layout/numbering.
 */
export function antiprismBoard(n: number): BoardConfig {
    assert(n >= 3, `n must be at least 3, got ${n}`);
    checkBoardSize(2 * n);
    const R = 1 / (2 * Math.sin(Math.PI / n));
    const h = 0.5 * Math.sqrt(1 - 4 * R * R * Math.sin(Math.PI / (2 * n)) ** 2);

    const top = (k: number) => k;
    const bot = (k: number) => n + k;
    const pos: number[][] = new Array(2 * n);
    for (let k = 0; k < n; k++) {
        const topTheta = (2 * Math.PI * k) / n;
        pos[top(k)] = [R * Math.cos(topTheta), R * Math.sin(topTheta), h];
        const botTheta = topTheta + Math.PI / n;
        pos[bot(k)] = [R * Math.cos(botTheta), R * Math.sin(botTheta), -h];
    }

    const adj = zeroAdj(2 * n);
    const connect = (i: number, j: number) => { adj[i][j] = 1; adj[j][i] = 1; };
    for (let k = 0; k < n; k++) {
        connect(top(k), top((k + 1) % n));
        connect(bot(k), bot((k + 1) % n));
        connect(top(k), bot(k));
        connect(top(k), bot((k - 1 + n) % n));
    }

    return make(new Embedding(3, pos), adj);
}
