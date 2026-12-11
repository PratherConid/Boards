import {
    type FractalDescr, type GlueEntry, computeFlakeGlue, EDGE_GLUE_OBJECT, computeNodeGlue, POINT_GLUE_OBJECT,
    type SubDescr,
} from './build.js';

/**
 * `r`/`c` for regularPolygonFractalDescr(nSides) - the per-sub-copy `scale`/`shift` it builds are
 * `r`/`c*leafPos[i]`, exactly as for dodeca/icosa/octahedron (see nodeEdgeMergeFlakeRec()'s own doc
 * comment for why every shape here satisfies `r + c = 1`, and regularPolygonFractalDescr()'s own doc
 * comment for exactly which vertex pair(s) requirement (2) below refers to).
 *
 * Fixed by the same two requirements as dodecahedronFractalDescr()/icosahedronFractalDescr()/
 * octahedronFractalDescr() (see dodecahedronFractalDescr()'s own doc comment): (1) leaf-level copies
 * must come out unit edge length, together with `r + c = 1`; (2) the relevant vertex pair(s) (see
 * regularPolygonFractalDescr()'s own doc comment) must actually coincide once transformed, which
 * pins `c/r`. For base edge `(0, 1)`, requirement (2)'s coincidence equation `r*(leafPos[a] -
 * leafPos[b]) = c*(leafPos[1] - leafPos[0])` - solved as complex numbers, `leafPos[j] = R*omega^j` -
 * always reduces to `c/r = sum_{j=-k}^{k} omega^j = 1 + 2*sum_{j=1}^{k} cos(2*pi*j/nSides)` for the
 * appropriate `k`: `k = nSides/4 - 1` when merging by edge (`a,b` = `1+nSides/4, -nSides/4` - see
 * regularPolygonFractalDescr()'s own doc comment), `k = floor(nSides/4)` when merging by node (`a,b`
 * = `1+floor(nSides/4), -floor(nSides/4)`) - verified numerically (both this ratio and the resulting
 * r,c) against an independent mergeClose()-based reference construction, for nSides=3..12 and
 * order=1..3.
 */
function regularPolygonFlakeRC(nSides: number): { r: number; c: number } {
    const isEdgeMerge = nSides % 4 === 0;
    const k = isEdgeMerge ? nSides / 4 - 1 : Math.floor(nSides / 4);
    let cosSum = 0;
    for (let j = 1; j <= k; j++) cosSum += Math.cos((2 * Math.PI * j) / nSides);
    const ratio = 1 + 2 * cosSum; // c/r
    const r = 1 / (1 + ratio), c = ratio / (1 + ratio); // r + c = 1
    return { r, c };
}

// Keyed by `${nSides},${center}` since the two `center` values produce genuinely different descrs.
const regularPolygonFractalDescrCache = new Map<string, FractalDescr>();

/**
 * The static description regularPolygonBoard() and regularPolygonFlake() both build on: nSides
 * unit-edge regular-nSides-gon vertices (`leafPos`, same construction as regularPolygonBoard()
 * itself) and their nSides cycle edges (`leafConn`). Cached per `(nSides, center)` (unlike dodeca/
 * icosa/octahedron's own single-shape caches) since regularPolygonFlake() isn't a fixed shape.
 *
 * For base edge `(i, i+1)`, every copy trivially shares the point `S_i(leafPos[i+1]) =
 * S_{i+1}(leafPos[i])` (true for ANY `r+c=1` construction, on any base graph - see
 * octahedronFractalDescr()'s own doc comment for the same observation) - that alone is a node merge
 * (`POINT_GLUE_OBJECT`). It upgrades to a genuine edge merge (`EDGE_GLUE_OBJECT`) only when a SECOND,
 * independent point also coincides: copy i's own vertex `1 + nSides/4` and copy (i+1)'s own vertex
 * `-nSides/4` (i.e. `nSides - nSides/4`) - which only exist as integer vertex indices when `nSides`
 * is a multiple of 4 (there are exactly 2 edges of a regular nSides-gon perpendicular to any given
 * edge exactly when 4 | nSides, and this second point is the far endpoint of one of them - found by
 * computeFlakeGlue()). For nSides not a multiple of 4, no such second point exists, so the base edge
 * stays a plain node merge - the nearest analogous point, copy i's own vertex `1 + floor(nSides/4)`
 * and copy (i+1)'s own vertex `-floor(nSides/4)` (found by computeNodeGlue()), verified (alongside
 * computeFlakeGlue()'s own search) to be the actual coincidence found, for every nSides tested
 * (3..12) - not merely asserted.
 *
 * If `center` is set and `nSides` is even and greater than 4, one further, auxiliary sub-copy is
 * added (see FractalDescr's own doc comment for what a `subDescr` entry beyond `leafPos.length`
 * means): a copy of the SAME shape sitting at the very center, glued to EVERY one of the nSides
 * regular copies at once (each its own `POINT_GLUE_OBJECT` entry), not just its neighbors. Its own
 * vertex `i` is required to coincide with copy `i`'s own vertex `i + nSides/2` (`i`'s antipode -
 * well-defined since `nSides` is even) - by symmetry the central copy can only be centered at the
 * origin (`shift = 0`; a full `nSides`-fold rotational symmetry rules out any other fixed point), so
 * this reduces to one scalar unknown, its own `scale`. Writing `leafPos[j] = R*omega^j` (omega = the
 * nSides-th root of unity) and using `leafPos[i+nSides/2] = -leafPos[i]` (nSides even): the
 * coincidence condition `scale*leafPos[i] = S_i(leafPos[i+nSides/2]) = r*(-leafPos[i]) + c*leafPos[i]`
 * must hold for every `i` simultaneously, which (since `leafPos[i]` sweeps every direction as `i`
 * varies) pins `scale = c - r` exactly - the `nSides > 4` restriction is exactly what keeps this
 * positive: nSides=4 has `c = r` (see regularPolygonFlakeRC()'s own doc comment - it's the
 * edge-merge case with `k=0`, i.e. `c/r=1`), which would degenerate the central copy to a single
 * point. Verified numerically (this `scale`, together with the resulting node/edge/degree counts)
 * against an independent mergeClose()-based reference construction, for nSides=6,8,10,12 and
 * order=1..3.
 */
export function regularPolygonFractalDescr(nSides: number, center: boolean): FractalDescr {
    const cacheKey = `${nSides},${center}`;
    const cached = regularPolygonFractalDescrCache.get(cacheKey);
    if (cached) return cached;

    const R = 1 / (2 * Math.sin(Math.PI / nSides)); // matches regularPolygonBoard()'s own unit-edge scale
    const leafPos: number[][] = [];
    for (let k = 0; k < nSides; k++) {
        const theta = (2 * Math.PI * k) / nSides;
        leafPos.push([R * Math.cos(theta), R * Math.sin(theta)]);
    }
    const leafConn: [number, number][] = [];
    for (let k = 0; k < nSides; k++) {
        const a = k, b = (k + 1) % nSides;
        leafConn.push(a < b ? [a, b] : [b, a]);
    }

    const { r, c } = regularPolygonFlakeRC(nSides);
    const glueMap = new Map<string, GlueEntry>();
    if (nSides % 4 === 0) {
        const glue = computeFlakeGlue(leafPos, leafConn, r, c);
        for (const [ga, gb, gc, gd, ge, gf] of glue)
            glueMap.set(`${ga},${gb}`, { object: EDGE_GLUE_OBJECT, selfVertices: [gc, gd], otherVertices: [ge, gf] });
    } else {
        const glue = computeNodeGlue(leafPos, leafConn, r, c);
        for (const [ga, gb, gm, gp] of glue)
            glueMap.set(`${ga},${gb}`, { object: POINT_GLUE_OBJECT, selfVertices: [gm], otherVertices: [gp] });
    }
    const subDescr: SubDescr[] = leafPos.map(v => ({ scale: r, shift: v.map(x => x * c) }));

    if (center && nSides % 2 === 0 && nSides > 4) {
        const centerIdx = subDescr.length;
        subDescr.push({ scale: c - r, shift: new Array(leafPos[0].length).fill(0) });
        for (let i = 0; i < nSides; i++)
            glueMap.set(`${i},${centerIdx}`,
                { object: POINT_GLUE_OBJECT, selfVertices: [(i + nSides / 2) % nSides], otherVertices: [i] });
    }

    const descr: FractalDescr = { leafPos, leafConn, subDescr, glueMap, globalScale: 1 / r };
    regularPolygonFractalDescrCache.set(cacheKey, descr);
    return descr;
}

let centralPentagonFractalDescrCache: FractalDescr | null = null;

/**
 * The static description centralPentagonFlake() builds on: a special case of
 * regularPolygonFractalDescr()'s own `center` feature that pentagon (`nSides=5`) can't use - pentagon
 * is odd, so a same-orientation central copy (that feature's own `scale = c - r`, always positive) has
 * no fixed point to sit at other than a degenerate one. Instead, pentagon's central copy sits at the
 * SAME scale magnitude but OPPOSITE orientation - `scale = -r`, `shift = 0` - a 180-degree rotation of
 * an ordinary sub-copy (found by brute-force distance search over `S_center(leafPos[i])` against every
 * sub-copy/vertex pair, not derived symbolically - pentagon's fifth-root-of-unity algebra doesn't
 * collapse as cleanly as the even-`nSides` case above, since `leafPos[i]` and `leafPos[(i+3)%5]` point
 * in genuinely different directions rather than being antipodal). That search found central copy
 * vertex `i` and vertex `i+1` coinciding with sub-copy `(i+3) % 5`'s own vertex `i` and vertex `i+1`
 * respectively - a whole shared EDGE, unlike regularPolygonFractalDescr()'s own central copy (always a
 * single shared node): `glueMap` gets one `EDGE_GLUE_OBJECT` entry per `i`, keyed `((i+3)%5,
 * centerIdx)`, `selfVertices = [i, i+1]`, `otherVertices = [i+1, i]` (the "crossed" correspondence - the
 * center's own vertex `i+1` is what coincides with subflake `(i+3)%5`'s vertex `i`, and vice versa).
 *
 * Unlike the pre-generalization design (see git history), this needs NO further, hand-derived data:
 * `EDGE_GLUE_OBJECT`'s own `addresses()` already describes how a growing edge subdivides, purely
 * combinatorially (see its own doc comment for why this works correctly even though the center is
 * reflected relative to the regular copies, with zero special-casing needed - this was the ORIGINAL
 * motivation for generalizing past the old `edgeGlueMap`/`edgeLevelUpMap` split, which needed a
 * hand-derived orientation fix here that this design makes unnecessary).
 */
export function centralPentagonFractalDescr(): FractalDescr {
    if (centralPentagonFractalDescrCache) return centralPentagonFractalDescrCache;

    const nSides = 5;
    const R = 1 / (2 * Math.sin(Math.PI / nSides)); // matches regularPolygonBoard()'s own unit-edge scale
    const leafPos: number[][] = [];
    for (let k = 0; k < nSides; k++) {
        const theta = (2 * Math.PI * k) / nSides;
        leafPos.push([R * Math.cos(theta), R * Math.sin(theta)]);
    }
    const leafConn: [number, number][] = [];
    for (let k = 0; k < nSides; k++) {
        const a = k, b = (k + 1) % nSides;
        leafConn.push(a < b ? [a, b] : [b, a]);
    }

    const { r, c } = regularPolygonFlakeRC(nSides);
    const nodeGlue = computeNodeGlue(leafPos, leafConn, r, c);
    const glueMap = new Map<string, GlueEntry>();
    for (const [ga, gb, gm, gp] of nodeGlue)
        glueMap.set(`${ga},${gb}`, { object: POINT_GLUE_OBJECT, selfVertices: [gm], otherVertices: [gp] });

    const subDescr: SubDescr[] = leafPos.map(v => ({ scale: r, shift: v.map(x => x * c) }));
    const centerIdx = subDescr.length;
    subDescr.push({ scale: -r, shift: new Array(leafPos[0].length).fill(0) });

    for (let i = 0; i < nSides; i++) {
        const a = i, b = (i + 1) % nSides;
        glueMap.set(`${(i + 3) % nSides},${centerIdx}`,
            { object: EDGE_GLUE_OBJECT, selfVertices: [a, b], otherVertices: [b, a] });
    }

    centralPentagonFractalDescrCache = { leafPos, leafConn, subDescr, glueMap, globalScale: 1 / r };
    return centralPentagonFractalDescrCache;
}
