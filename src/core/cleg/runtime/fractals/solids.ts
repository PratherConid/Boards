import { type FractalDescr, computeFlakeGlue, type GlueEntry, EDGE_GLUE_OBJECT, type SubDescr } from './build.js';
import { zeroAdj } from '../topology.js';

let dodecahedronFractalDescrCache: FractalDescr | null = null;

/**
 * The static description dodecahedronBoard() and dodecahedronFlake() both build on: 20 unit-edge
 * regular-dodecahedron vertices (`leafPos`) and their 30 edges (`leafConn`). Vertices form 4 groups
 * of the classic "three mutually orthogonal golden rectangles" construction (`phi` = golden ratio): 8
 * cube corners `(sa, sb, sc)`, plus 4+4+4 more at `(0, sb/phi, sc*phi)`, `(sa/phi, sb*phi, 0)`,
 * `(sa*phi, 0, sc/phi)` - each coordinate independently `+-1`. At that raw scale, edge length is
 * `2/phi`; every coordinate below is pre-multiplied by `phi/2` so edges come out exactly 1.
 *
 * Connectivity (worked out by checking which vertex pairs land exactly 1 apart, then cross-checked
 * against the dodecahedron's known 30-edge, degree-3-per-vertex structure): each cube vertex
 * `(sa, sb, sc)` connects to exactly one vertex in each of the other 3 groups - `(0, sb/phi,
 * sc*phi)`, `(sa/phi, sb*phi, 0)`, `(sa*phi, 0, sc/phi)` - and each of those 12 non-cube vertices'
 * third edge (beyond its 2 cube-vertex edges) goes to its own sign-flipped partner within the same
 * group, e.g. `(0, sb/phi, sc*phi)` - `(0, -sb/phi, sc*phi)`.
 *
 * `glueMap` is found by computeFlakeGlue() over all 30x30 candidate base-edge pairs (verified unique
 * and consistent for all 30 base edges) - every entry uses `EDGE_GLUE_OBJECT`; `subDescr[i]` is
 * `{ scale: r, shift: c*leafPos[i] }` for every `i` - i.e. every sub-copy uses the exact same `r`,
 * `c` here (unlike SubDescr's own doc comment's general case), fixed by two requirements: (1)
 * leaf-level (deepest) copies must come out unit edge length; (2) each glue-map entry's two named
 * edges must actually coincide once transformed. Requirement (2) forces `c/r = phi^2` (verified
 * numerically: the unique ratio producing a consistent edge match across all 30 base edges - a plain
 * per-vertex single-point join, by contrast, only needs c=r, at any scale, which is a fundamentally
 * different and simpler construction that does NOT reproduce a shared edge - see this function's git
 * history for that false start). Requirement (1), combined with `r + c = 1` (see
 * nodeEdgeMergeFlakeRec()'s own doc comment for why every shape here satisfies that), then fixes
 * `r = 1/(2+phi)` exactly - this also reproduces a levels-grow-by-`(2+phi)` size relation for free
 * (`globalScale = 1/r = 2+phi` - verified numerically that circumradius(n+1)/circumradius(n) ==
 * 2+phi exactly, at both n=1->2 and n=2->3), cached since this is all fixed, shape-level data that
 * never changes.
 */
export function dodecahedronFractalDescr(): FractalDescr {
    if (dodecahedronFractalDescrCache) return dodecahedronFractalDescrCache;

    const phi = (1 + Math.sqrt(5)) / 2;
    const scale = phi / 2; // normalizes edge length (2/phi at the raw scale above) to exactly 1
    const s = (bit: number) => (bit === 0 ? 1 : -1); // 0/1 sign-bit -> +-1

    const xIdx = (sa: number, sb: number, sc: number) => sa * 4 + sb * 2 + sc;
    const yIdx = (sb: number, sc: number) => 8 + sb * 2 + sc;
    const zIdx = (sa: number, sb: number) => 12 + sa * 2 + sb;
    const wIdx = (sa: number, sc: number) => 16 + sa * 2 + sc;

    const leafPos: number[][] = new Array(20);
    for (let sa = 0; sa < 2; sa++)
        for (let sb = 0; sb < 2; sb++)
            for (let sc = 0; sc < 2; sc++)
                leafPos[xIdx(sa, sb, sc)] = [s(sa) * scale, s(sb) * scale, s(sc) * scale];
    for (let sb = 0; sb < 2; sb++)
        for (let sc = 0; sc < 2; sc++)
            leafPos[yIdx(sb, sc)] = [0, (s(sb) / phi) * scale, s(sc) * phi * scale];
    for (let sa = 0; sa < 2; sa++)
        for (let sb = 0; sb < 2; sb++)
            leafPos[zIdx(sa, sb)] = [(s(sa) / phi) * scale, s(sb) * phi * scale, 0];
    for (let sa = 0; sa < 2; sa++)
        for (let sc = 0; sc < 2; sc++)
            leafPos[wIdx(sa, sc)] = [s(sa) * phi * scale, 0, (s(sc) / phi) * scale];

    const leafConn: [number, number][] = [];
    for (let sa = 0; sa < 2; sa++)
        for (let sb = 0; sb < 2; sb++)
            for (let sc = 0; sc < 2; sc++) {
                const x = xIdx(sa, sb, sc);
                leafConn.push([x, yIdx(sb, sc)], [x, zIdx(sa, sb)], [x, wIdx(sa, sc)]);
            }
    for (let sc = 0; sc < 2; sc++) leafConn.push([yIdx(0, sc), yIdx(1, sc)]);
    for (let sb = 0; sb < 2; sb++) leafConn.push([zIdx(0, sb), zIdx(1, sb)]);
    for (let sa = 0; sa < 2; sa++) leafConn.push([wIdx(sa, 0), wIdx(sa, 1)]);

    const r = 1 / (2 + phi);
    const c = phi * phi * r;
    const glue = computeFlakeGlue(leafPos, leafConn, r, c);
    const glueMap = new Map<string, GlueEntry>(
        glue.map(([ga, gb, gc, gd, ge, gf]): [string, GlueEntry] =>
            [`${ga},${gb}`, { object: EDGE_GLUE_OBJECT, selfVertices: [gc, gd], otherVertices: [ge, gf] }]),
    );
    const subDescr: SubDescr[] = leafPos.map(v => ({ scale: r, shift: v.map(x => x * c) }));

    dodecahedronFractalDescrCache = { leafPos, leafConn, subDescr, glueMap, globalScale: 1 / r };
    return dodecahedronFractalDescrCache;
}

let icosahedronFractalDescrCache: FractalDescr | null = null;

/**
 * The static description icosahedronBoard() and icosahedronFlake() both build on: 12 unit-edge
 * regular-icosahedron vertices (`leafPos`) and their 30 edges (`leafConn`). Vertices form 3 groups of
 * 4, each the set of cyclic-coordinate permutations of `(0, +-1, +-phi)` (`phi` = golden ratio)
 * sharing one fixed-zero axis: `A(sp, sq) = (0, sp, sq*phi)`, `B(sp, sq) = (sp, sq*phi, 0)`,
 * `C(sp, sq) = (sq*phi, 0, sp)`, each coordinate independently `+-1`. At that raw scale, edge length
 * is 2; every coordinate below is pre-multiplied by 1/2 so edges come out exactly 1.
 *
 * Connectivity (worked out by checking which vertex pairs land exactly the minimum distance apart,
 * then cross-checked against the icosahedron's known 30-edge, degree-5-per-vertex structure - this
 * one is easy to get backwards by hand, so every relation below was independently re-derived
 * algebraically, not just pattern-matched from a couple of examples): within each group, `(sp, sq)`
 * connects to its own sign-flipped-`sp` partner `(-sp, sq)`. Across groups, the three relations cycle
 * A -> B -> C -> A, each keyed off the *sending* group's own `sp`: `A(sp, sq)` connects to both
 * `B(+-1, sp)`; `B(sp, sq)` connects to both `C(+-1, sp)`; `C(sp, sq)` connects to both `A(+-1, sp)`.
 *
 * `glueMap` is found by computeFlakeGlue() over all 30x30 candidate base-edge pairs (verified unique
 * and consistent for all 30 base edges, and that no non-adjacent vertex pair has any coincidence at
 * all) - every entry uses `EDGE_GLUE_OBJECT`; `subDescr[i]` is `{ scale: r, shift: c*leafPos[i] }`
 * for every `i`, fixed by the same two requirements as dodecahedronFractalDescr() (see its own doc
 * comment). Requirement (2) forces `c/r = phi` here (verified numerically - the unique ratio
 * producing a consistent edge match across all 30 base edges). Requirement (1), with `r + c = 1`,
 * then fixes `r = 1/(1+phi)` exactly - `globalScale = 1/r = 1+phi` (also equal to `phi^2`, the
 * classic 2D "pentaflake" inflation factor) - verified numerically that
 * circumradius(n+1)/circumradius(n) == 1+phi exactly, at both n=1->2 and n=2->3.
 */
export function icosahedronFractalDescr(): FractalDescr {
    if (icosahedronFractalDescrCache) return icosahedronFractalDescrCache;

    const phi = (1 + Math.sqrt(5)) / 2;
    const scale = 0.5; // normalizes edge length (2 at the raw scale above) to exactly 1
    const s = (bit: number) => (bit === 0 ? 1 : -1); // 0/1 sign-bit -> +-1

    const aIdx = (sp: number, sq: number) => sp * 2 + sq;
    const bIdx = (sp: number, sq: number) => 4 + sp * 2 + sq;
    const cIdx = (sp: number, sq: number) => 8 + sp * 2 + sq;

    const leafPos: number[][] = new Array(12);
    for (let sp = 0; sp < 2; sp++)
        for (let sq = 0; sq < 2; sq++) {
            leafPos[aIdx(sp, sq)] = [0, s(sp) * scale, s(sq) * phi * scale];
            leafPos[bIdx(sp, sq)] = [s(sp) * scale, s(sq) * phi * scale, 0];
            leafPos[cIdx(sp, sq)] = [s(sq) * phi * scale, 0, s(sp) * scale];
        }

    const adj = zeroAdj(12);
    const connect = (i: number, j: number) => { adj[i][j] = 1; adj[j][i] = 1; };

    // Same-group edges: flip sp, keep sq.
    for (let sq = 0; sq < 2; sq++) {
        connect(aIdx(0, sq), aIdx(1, sq));
        connect(bIdx(0, sq), bIdx(1, sq));
        connect(cIdx(0, sq), cIdx(1, sq));
    }
    // Cross-group edges: A(sp,sq) ~ B(*,sp); B(sp,sq) ~ C(*,sp); C(sp,sq) ~ A(*,sp).
    for (let sp = 0; sp < 2; sp++)
        for (let sq = 0; sq < 2; sq++)
            for (let free = 0; free < 2; free++) {
                connect(aIdx(sp, sq), bIdx(free, sp));
                connect(bIdx(sp, sq), cIdx(free, sp));
                connect(cIdx(sp, sq), aIdx(free, sp));
            }
    const leafConn: [number, number][] = [];
    for (let i = 0; i < 12; i++)
        for (let j = i + 1; j < 12; j++)
            if (adj[i][j]) leafConn.push([i, j]);

    const r = 1 / (1 + phi);
    const c = phi * r;
    const glue = computeFlakeGlue(leafPos, leafConn, r, c);
    const glueMap = new Map<string, GlueEntry>(
        glue.map(([ga, gb, gc, gd, ge, gf]): [string, GlueEntry] =>
            [`${ga},${gb}`, { object: EDGE_GLUE_OBJECT, selfVertices: [gc, gd], otherVertices: [ge, gf] }]),
    );
    const subDescr: SubDescr[] = leafPos.map(v => ({ scale: r, shift: v.map(x => x * c) }));

    icosahedronFractalDescrCache = { leafPos, leafConn, subDescr, glueMap, globalScale: 1 / r };
    return icosahedronFractalDescrCache;
}

let octahedronFractalDescrCache: FractalDescr | null = null;

/**
 * The static description octahedronFlake() builds on: the same 6 unit-edge regular-octahedron
 * vertices/12 edges as orthoplexBoard(3) (octahedronBoard()'s own construction, reproduced here
 * rather than reused so this function owns its own `leafPos`/`leafConn`) - vertex `2k`/`2k+1` are the
 * `+-scale` points on axis `k`, and are each other's antipode; every non-antipodal pair is an edge.
 *
 * `glueMap` is found by computeFlakeGlue() over all 12x12 candidate base-edge pairs, every entry
 * using `EDGE_GLUE_OBJECT`; `subDescr[i]` is `{ scale: r, shift: c*leafPos[i] }` for every `i`,
 * fixed by the same two requirements as dodecahedronFractalDescr() (see its own doc comment).
 * Requirement (2) forces `c=r` here (unlike dodeca/icosa's `c/r = phi^2`/`phi` - verified
 * numerically: the unique ratio producing a consistent edge match across all 12 base edges), and
 * requirement (1), with `r + c = 1`, then fixes `r = c = 1/2` exactly - a plain midpoint join,
 * `S_i(x) = (x + leafPos[i]) / 2`. Unlike dodeca/icosahedron, octahedron's own non-edges (the 3
 * antipodal pairs) are deliberately left out of the search entirely - not because they don't
 * coincide (they do: every copy's own antipodal-attachment corner lands on the same shared center
 * point, since `S_i(leafPos[antipode(i)]) = r*(-leafPos[i]) + c*leafPos[i] = (c-r)*leafPos[i] = 0`
 * once `c = r`, for every `i`), but because that coincidence needs no glue entry of its own: it
 * already follows transitively from the 12 real-edge glue relations, since octahedron's real-edge
 * graph (every vertex adjacent to all but its own antipode) connects any two antipodal copies
 * through a third common neighbor - and nodeEdgeMergeFlakeRec()'s own mergeBoards() call resolves
 * transitive coincidences like that automatically (see mergeBoards()'s own doc comment), unlike the
 * sequential per-step folding this construction originally used and was rewritten away from for
 * exactly this reason. `globalScale = 1/r = 2` is this shape's own levels-grow-by-2 size relation
 * (verified numerically that circumradius(n+1)/circumradius(n) == 2 exactly, at both n=1->2 and
 * n=2->3) - the same role `2+phi`/`1+phi` play for dodeca/icosa.
 */
export function octahedronFractalDescr(): FractalDescr {
    if (octahedronFractalDescrCache) return octahedronFractalDescrCache;

    const edgeScale = 1 / Math.sqrt(2); // matches orthoplexBoard()'s own normalization to unit edge length
    const leafPos: number[][] = [];
    for (let k = 0; k < 3; k++) {
        const plus = [0, 0, 0], minus = [0, 0, 0];
        plus[k] = edgeScale;
        minus[k] = -edgeScale;
        leafPos.push(plus, minus);
    }
    const antipode = (i: number) => i % 2 === 0 ? i + 1 : i - 1;
    const leafConn: [number, number][] = [];
    for (let i = 0; i < 6; i++)
        for (let j = i + 1; j < 6; j++)
            if (j !== antipode(i)) leafConn.push([i, j]);

    const r = 0.5, c = 0.5;
    const glue = computeFlakeGlue(leafPos, leafConn, r, c);
    const glueMap = new Map<string, GlueEntry>(
        glue.map(([ga, gb, gc, gd, ge, gf]): [string, GlueEntry] =>
            [`${ga},${gb}`, { object: EDGE_GLUE_OBJECT, selfVertices: [gc, gd], otherVertices: [ge, gf] }]),
    );
    const subDescr: SubDescr[] = leafPos.map(v => ({ scale: r, shift: v.map(x => x * c) }));

    octahedronFractalDescrCache = { leafPos, leafConn, subDescr, glueMap, globalScale: 1 / r };
    return octahedronFractalDescrCache;
}
