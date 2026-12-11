import { type BoardConfig, Embedding, assert } from '../types.js';
import { dodecahedronFractalDescr, icosahedronFractalDescr, octahedronFractalDescr } from '../fractals/solids.js';
import { zeroAdj } from '../topology.js';
import { make } from './config.js';
import { buildFractal } from '../fractals/build.js';
import { regularPolygonFractalDescr, centralPentagonFractalDescr } from '../fractals/polygons.js';
import { mengerFractalDescr } from '../fractals/menger.js';

/**
 * A regular dodecahedron: 20 vertices, 12 pentagonal faces, 30 unit-length edges, centered at the
 * origin - dodecahedronFractalDescr()'s own `leafPos`/`leafConn` (see that function's own doc comment
 * for the construction), simply assembled into a BoardConfig.
 */
export function dodecahedronBoard(): BoardConfig {
    const { leafPos, leafConn } = dodecahedronFractalDescr();
    const adj = zeroAdj(leafPos.length);
    for (const [a, b] of leafConn) { adj[a][b] = 1; adj[b][a] = 1; }
    return make(new Embedding(3, leafPos), adj);
}

/**
 * The "flake" fractal generalization of a regular dodecahedron - n=1 is the plain dodecahedron itself
 * (dodecahedronFractalDescr()'s own `leafPos`/`leafConn`, unit edge length); n>1 recurses into 20
 * order-(n-1) copies, one attached at each of the 20 vertices (see nodeEdgeMergeFlakeRec()'s own doc
 * comment for the recursive construction, and dodecahedronFractalDescr()'s own doc comment for how
 * its `subDescr`/`edgeGlueMap` are derived). Unlike a simplex-style flake (sierpinskiSimplex/
 * sierpinskiRec - every pair of adjacent copies sharing a single point), copies here share a full
 * EDGE, growing with recursion depth.
 */
export function dodecahedronFlake(n: number): BoardConfig {
    assert(Number.isInteger(n) && n >= 1, `n must be a positive integer, got ${n}`);
    const built = buildFractal(n, dodecahedronFractalDescr());
    return make(new Embedding(3, built.pos), built.adj);
}

/**
 * A regular icosahedron: 12 vertices, 20 triangular faces, 30 unit-length edges, centered at the
 * origin - icosahedronFractalDescr()'s own `leafPos`/`leafConn` (see that function's own doc comment
 * for the construction), simply assembled into a BoardConfig.
 */
export function icosahedronBoard(): BoardConfig {
    const { leafPos, leafConn } = icosahedronFractalDescr();
    const adj = zeroAdj(leafPos.length);
    for (const [a, b] of leafConn) { adj[a][b] = 1; adj[b][a] = 1; }
    return make(new Embedding(3, leafPos), adj);
}

/**
 * The "flake" fractal generalization of a regular icosahedron - n=1 is the plain icosahedron itself
 * (icosahedronFractalDescr()'s own `leafPos`/`leafConn`, unit edge length); n>1 recurses into 12
 * order-(n-1) copies, one attached at each of the 12 vertices - exactly the same overall scheme as
 * dodecahedronFlake() (see nodeEdgeMergeFlakeRec()'s own doc comment for the recursive construction,
 * and icosahedronFractalDescr()'s own doc comment for how its `subDescr`/`edgeGlueMap` are derived),
 * just with 12 vertices/30 edges instead of 20 vertices/30 edges.
 */
export function icosahedronFlake(n: number): BoardConfig {
    assert(Number.isInteger(n) && n >= 1, `n must be a positive integer, got ${n}`);
    const built = buildFractal(n, icosahedronFractalDescr());
    return make(new Embedding(3, built.pos), built.adj);
}

/**
 * The "flake" fractal generalization of a regular octahedron - n=1 is the plain octahedron itself
 * (octahedronFractalDescr()'s own `leafPos`/`leafConn`, unit edge length); n>1 recurses into 6
 * order-(n-1) copies, one attached at each of the 6 vertices - the same overall scheme as
 * dodecahedronFlake()/icosahedronFlake() (see nodeEdgeMergeFlakeRec()'s own doc comment for the
 * recursive construction, and octahedronFractalDescr()'s own doc comment for how its `subDescr`/
 * `edgeGlueMap` are derived, including why the 3 antipodal non-edges need no glue entry of their own).
 */
export function octahedronFlake(n: number): BoardConfig {
    assert(Number.isInteger(n) && n >= 1, `n must be a positive integer, got ${n}`);
    const built = buildFractal(n, octahedronFractalDescr());
    return make(new Embedding(3, built.pos), built.adj);
}

/**
 * The "flake" fractal generalization of a regular polygon - order=1 is the plain nSides-gon itself
 * (regularPolygonFractalDescr()'s own `leafPos`/`leafConn`, unit edge length, same as
 * regularPolygonBoard()); order>1 recurses into nSides order-(order-1) copies, one attached at each
 * of the nSides vertices - the same overall scheme as dodecahedronFlake()/icosahedronFlake()/
 * octahedronFlake() (see nodeEdgeMergeFlakeRec()'s own doc comment for the recursive construction).
 * Unlike those three (always an edge merge, or - octahedron - always transitively equivalent to one),
 * a regular-polygon flake's base edges merge by a whole growing EDGE when nSides is a multiple of 4,
 * and by a single, non-growing NODE otherwise - see regularPolygonFractalDescr()'s own doc comment
 * for exactly which point(s) and why, and regularPolygonFractalDescr()'s own fractals/polygons.ts sibling
 * regularPolygonFlakeRC()'s own doc comment for how `r`, `c` follow from that.
 */
export function regularPolygonFlake(nSides: number, order: number): BoardConfig {
    assert(Number.isInteger(nSides) && nSides >= 3, `nSides must be an integer at least 3, got ${nSides}`);
    assert(Number.isInteger(order) && order >= 1, `order must be a positive integer, got ${order}`);
    const built = buildFractal(order, regularPolygonFractalDescr(nSides, false));
    return make(built.pos, built.adj);
}

/**
 * The "flake" fractal generalization of a regular polygon, with an extra copy sitting at the exact
 * center of every recursion level, glued to all nSides regular copies at once - see
 * regularPolygonFractalDescr()'s own doc comment for the full derivation (why the central copy's own
 * `shift` must be zero and its `scale` must be `c - r`). Otherwise identical to regularPolygonFlake()
 * (see its own doc comment). Only actually adds a central copy when `nSides` is even and greater than
 * 4 (exactly when the central copy's own derived scale comes out positive and non-degenerate - see
 * regularPolygonFractalDescr()'s own doc comment); for any other `nSides`, silently falls back to
 * plain regularPolygonFlake()'s own construction (regularPolygonFractalDescr()'s own `center`
 * argument already no-ops in that case) rather than rejecting the input.
 */
export function centralRegularPolygonFlake(nSides: number, order: number): BoardConfig {
    assert(Number.isInteger(nSides) && nSides >= 3, `nSides must be an integer at least 3, got ${nSides}`);
    assert(Number.isInteger(order) && order >= 1, `order must be a positive integer, got ${order}`);
    const built = buildFractal(order, regularPolygonFractalDescr(nSides, true));
    return make(built.pos, built.adj);
}

/**
 * The special-case pentagon flake with a central copy at every recursion level - see
 * centralPentagonFractalDescr()'s own doc comment for why pentagon needs its own dedicated
 * construction rather than centralRegularPolygonFlake()'s general even-`nSides` one (odd `nSides` has
 * no same-orientation fixed point for a central copy to sit at; pentagon's own central copy instead
 * sits at the opposite orientation, `scale = -r`). Otherwise the same overall scheme as
 * regularPolygonFlake()/centralRegularPolygonFlake() (see nodeEdgeMergeFlakeRec()'s own doc comment
 * for the recursive construction).
 */
export function centralPentagonFlake(order: number): BoardConfig {
    assert(Number.isInteger(order) && order >= 1, `order must be a positive integer, got ${order}`);
    const built = buildFractal(order, centralPentagonFractalDescr());
    return make(built.pos, built.adj);
}

/**
 * The `dim`-dimensional Menger-sponge-family "flake" fractal (dim=1 is the Cantor set, dim=2 the
 * Sierpinski carpet, dim=3 the classical Menger sponge, and so on - see mengerFractalDescr()'s own
 * doc comment for the full derivation `order`/`dim`/`indicator` feed into): `order`=1 is the plain
 * unit `dim`-cube itself; `order`>1 recurses into one order-(order-1) copy per surviving sub-cube of
 * `indicator`'s own `3^dim`-minus-removed-classes subdivision, each sharing a whole growing sub-face
 * - not just a point - with every touching copy (mengerFractalDescr()'s own "hyperface" glue
 * object). `indicator` must have exactly `dim + 1` entries (`mengerFractalDescr()`'s own
 * requirement) - `[0, 0, 1, 1]` at `dim=3` is the classical Menger sponge (the center and 6
 * face-centers removed, 12 edge-mid and 8 corner sub-cubes kept, 20 of 27 total).
 */
export function mengerSpongeFlake(order: number, dim: number, indicator: number[]): BoardConfig {
    assert(Number.isInteger(order) && order >= 1, `order must be a positive integer, got ${order}`);
    assert(Number.isInteger(dim) && dim >= 1, `dim must be a positive integer, got ${dim}`);
    assert(indicator.length === dim + 1,
        `indicator must be a length-${dim + 1} list of 0/1 entries, got [${indicator}]`);
    const built = buildFractal(order, mengerFractalDescr(dim, indicator));
    return make(new Embedding(dim, built.pos), built.adj);
}
