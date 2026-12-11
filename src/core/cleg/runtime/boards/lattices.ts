import { type BoardConfig, assert } from '../types.js';
import { zeroAdj } from '../topology.js';
import { make } from './config.js';
import { quotientBoard } from './transforms.js';

// The 6 axial hex directions, shared by triangularHexBoard/hexBoard/trihexBoard below.
const AXIAL_DIRS: [number, number][] = [[1,0],[1,-1],[0,-1],[-1,0],[-1,1],[0,1]];

// Builds a triangular-lattice board from an explicit list of axial (q, r) coordinates - the shared
// tail of triangularHexBoard/hexBoard/trihexBoard below, once each has decided which axial points
// survive (differently per function - directly by hex-distance for triangularHexBoard, or via a
// coarser erased-sublattice "centers" set for hexBoard/trihexBoard - see each function's own doc
// comment). Two surviving points are connected iff axially adjacent (AXIAL_DIRS); positions use the
// same rowDist row spacing as `triangularBoard`.
function triangularLatticeBoard(coords: [number, number][]): BoardConfig {
    const rowDist = Math.sqrt(3) / 2;
    const N = coords.length;
    const idx = new Map<string, number>();
    coords.forEach(([q, r], i) => idx.set(`${q},${r}`, i));
    const pos = coords.map(([q, r]) => [q + r / 2, rowDist * r]);
    const adj = zeroAdj(N);
    for (let i = 0; i < N; i++) {
        const [q, r] = coords[i];
        for (const [dq, dr] of AXIAL_DIRS) {
            const ni = idx.get(`${q+dq},${r+dr}`);
            if (ni !== undefined) adj[i][ni] = 1;
        }
    }
    return make(pos, adj);
}

/**
 * A triangular-lattice board arranged in a hexagon shape, with `d` layers of triangles surrounding
 * the central point (side length d+1, in hex terms) - the shape used by boards like Havannah/Y.
 * Not tiled by hexagons - see hexagonalBoard (TODO) for that. Cells are indexed by axial
 * coordinates (q, r) with max(|q|, |r|, |q+r|) <= d (hex distance from the center), laid out on the
 * same triangular lattice as `triangularBoard` (unit edge length, rowDist row spacing); each cell
 * connects to its up to six axial neighbors.
 */
export function triangularHexBoard(d: number): BoardConfig {
    assert(d >= 0, `d must be non-negative, got d=${d}`);
    const coords: [number, number][] = [];
    for (let q = -d; q <= d; q++)
        for (let r = Math.max(-d, -d - q); r <= Math.min(d, d - q); r++)
            coords.push([q, r]);
    return triangularLatticeBoard(coords);
}

/**
 * A board actually tiled by regular hexagons: a central hexagonal cell surrounded by `d` further
 * layers of hexagonal cells (honeycomb topology - degree 3 in the interior, degree 2 on the
 * boundary). Built by carving the honeycomb lattice out of the same triangular lattice
 * `triangularHexBoard` uses, rather than laying out hexagons directly: a triangular lattice is
 * 3-colorable (color(q, r) = (q - r) mod 3) into three interlocking triangular sublattices, and the
 * points of any one color class are exactly the *centers* of the hexagonal faces formed by the
 * other two colors' points - so "erasing" one color class turns the triangular lattice into a
 * honeycomb lattice, with the erased points marking where each hexagonal face used to be.
 * `centers` enumerates that color-0 sublattice - itself a triangular lattice, spanned by (q, r) =
 * a*(1,1) + b*(2,-1) (both color 0, at a 60° angle, so (a, b) is a fresh axial coordinate system
 * for it) - restricted to hex-distance <= d in (a, b), i.e. the center cell plus d surrounding
 * rings of cells. Each kept center then contributes its six triangular-lattice neighbors as that
 * hexagon's six corners; two corners are connected iff they're triangular-lattice-adjacent, which
 * reproduces exactly the honeycomb edges (every triangular-lattice edge between two non-color-0
 * points borders exactly two color-0 points, i.e. two hexagonal faces) without needing a separate
 * erase/dedupe pass over edges.
 */
export function hexBoard(d: number): BoardConfig {
    assert(d >= 0, `d must be non-negative, got d=${d}`);
    const centers: [number, number][] = [];
    for (let a = -d; a <= d; a++)
        for (let b = Math.max(-d, -d - a); b <= Math.min(d, d - a); b++)
            centers.push([a + 2 * b, a - b]);

    const vertices = new Map<string, [number, number]>();
    for (const [q, r] of centers)
        for (const [dq, dr] of AXIAL_DIRS)
            vertices.set(`${q+dq},${r+dr}`, [q + dq, r + dr]);
    return triangularLatticeBoard([...vertices.values()]);
}

/**
 * A trihexagonal ("hexdel") tiling: hexagons and triangles alternate, 2 of each around every
 * vertex (degree 4 in the interior) - `d` layers of hexagons, connected by triangles, surrounding
 * a central hexagon. Built the same way as `hexBoard` - as the triangular lattice with certain
 * nodes removed - but with a coarser removed sublattice: instead of `hexBoard`'s 1-of-3 coloring
 * (which erases every triangular face along with 2/3 of the nodes, leaving pure honeycomb), this
 * removes the 1-of-4 sublattice where both axial coordinates are even (`centers`, spanned by
 * (2, 0)/(0, 2) - double the original lattice spacing - restricted to hex-distance <= d in its own
 * halved (a, b) = (q/2, r/2) coordinates). Erasing only 1/4 of the nodes leaves each surviving node
 * with 4 of its 6 original neighbors (2 got erased), which works out to exactly 2 hexagon-bordering
 * and 2 triangle-bordering edges per node - so, just like `hexBoard`, simply connecting
 * triangular-lattice-adjacent survivors reproduces both the hexagons (surrounding each erased node)
 * and the triangles (the untouched elementary triangles of the original lattice) with no separate
 * pass needed for either.
 */
export function trihexBoard(d: number): BoardConfig {
    assert(d >= 0, `d must be non-negative, got d=${d}`);
    const centers: [number, number][] = [];
    for (let a = -d; a <= d; a++)
        for (let b = Math.max(-d, -d - a); b <= Math.min(d, d - a); b++)
            centers.push([2 * a, 2 * b]);

    const vertices = new Map<string, [number, number]>();
    for (const [q, r] of centers)
        for (const [dq, dr] of AXIAL_DIRS)
            vertices.set(`${q+dq},${r+dr}`, [q + dq, r + dr]);
    return triangularLatticeBoard([...vertices.values()]);
}

/**
 * A `w × h` grid of `g × g` squares, each rotated 45° and internally connected as an ordinary
 * grid, but with NO connections between squares yet - `gap` is the extra distance (beyond the
 * squares' own natural closest-corner distance) separating adjacent squares. Returns `pos`/`adj`
 * for the disconnected squares plus `interConn`: for every pair of horizontally/vertically
 * adjacent squares, the pair of their own closest corner node indices, left for a caller to glue
 * or connect as it sees fit (see `glueTwistedSquareBoard`/`twistedSquareBoard`, gap=0/1 respectively).
 */
function tiltedDisconnectedSquareBoard(w: number, h: number, g: number, gap: number) {
    const rm = Math.SQRT2 / 2;
    const sqWidth = (g - 1) * Math.SQRT2 + gap;
    const pos: number[][] = [];
    for (let rb = 0; rb < h; rb++)
        for (let cb = 0; cb < w; cb++) {
            const bx = (cb - (w-1)/2) * sqWidth;
            const by = (rb - (h-1)/2) * sqWidth;
            for (let r = 0; r < g; r++)
                for (let c = 0; c < g; c++) {
                    const lx = c - (g-1)/2, ly = r - (g-1)/2;
                    pos.push([bx + rm*lx - rm*ly, by + rm*lx + rm*ly]);
                }
        }
    const N = w * h * g * g;
    const adj = zeroAdj(N);
    const bIdx = (rb: number, cb: number) => (rb * w + cb) * g * g;
    for (let rb = 0; rb < h; rb++)
        for (let cb = 0; cb < w; cb++) {
            const b = bIdx(rb, cb);
            // Edges within the squares
        for (let r = 0; r < g; r++)
                for (let c = 0; c < g; c++)
                    for (const [dr, dc] of [[0,1],[1,0],[0,-1],[-1,0]]) {
                        const nr = r+dr, nc = c+dc;
                        if (nr<0||nr>=g||nc<0||nc>=g) continue;
                        adj[b+r*g+c][b+nr*g+nc] = 1;
                    }
        }
    // Connections between the squares
    const interConn: [number, number][] = [];
    for (let rb = 0; rb < h; rb++)
        for (let cb = 0; cb < w; cb++) {
            const b = bIdx(rb, cb);
            for (const [dr, dc] of [[0,1],[1,0],[0,-1],[-1,0]]) {
                const nrb = rb+dr, ncb = cb+dc;
                if (nrb<0||nrb>=h||ncb<0||ncb>=w) continue;
                const nb = bIdx(nrb, ncb);
                const selfIdx  = ((dr - dc + 1) >> 1) * g * (g-1) + ((dr + dc + 1) >> 1) * (g-1);
                const otherIdx = g*g - 1 - selfIdx;
                interConn.push([b + selfIdx, nb + otherIdx]);
            }
        }
    return { pos, adj, interConn, N };
}

/**
 * A board of `w × h` squares each rotated 45°, arranged in a rectangle. The squares have
 * the usual square topology. The closest nodes of two adjacent squares are glued together.
 */
export function glueTwistedSquareBoard(w: number, h: number, g: number): BoardConfig {
    assert(w > 0 && h > 0 && g > 0, `w, h, and g must be positive, got w=${w} h=${h} g=${g}`);
    const { pos, adj, interConn } = tiltedDisconnectedSquareBoard(w, h, g, 0.0);
    const bc = make(pos, adj);
    return quotientBoard(bc, interConn);
}

/**
 * A board of `w × h` squares each rotated 45°, arranged in a rectangle. The squares have
 * the usual square topology. The closest nodes of two adjacent squares are connected.
 */
export function twistedSquareBoard(w: number, h: number, g: number): BoardConfig {
    assert(w > 0 && h > 0 && g > 0, `w, h, and g must be positive, got w=${w} h=${h} g=${g}`);
    const { pos, adj, interConn } = tiltedDisconnectedSquareBoard(w, h, g, 1.0);
    for (const [i, j] of interConn) { adj[i][j] = 1; adj[j][i] = 1; }
    return make(pos, adj);
}

/**
 * A `w × h` grid of unit squares, each rotated ±30° in a checkerboard pattern, arranged as a snub
 * square tiling. Each pair of adjacent squares is connected two ways: their nearest corners are
 * glued into a single shared node, and their next-nearest corners are joined by one new edge - that
 * new edge, together with each square's own two boundary edges reaching its own glued/joined
 * corners, closes into a genuine 3-node triangular gap face (see topology.ts's findSimplices(adj, 2)) the
 * same way each square's own 4 corners already form a genuine quad face (findQuads).
 */
export function snubSquareBoard(w: number, h: number): BoardConfig {
    assert(w > 0 && h > 0, `w and h must be positive, got w=${w} h=${h}`);

    const spacing = 0.5 + Math.sqrt(3) / 2;
    const pos: number[][] = [];
    for (let rb = 0; rb < h; rb++)
        for (let cb = 0; cb < w; cb++) {
            const bx = (cb - (w-1)/2) * spacing;
            const by = (rb - (h-1)/2) * spacing;
            const angle = ((rb + cb) % 2 === 0 ? -1 : 1) * Math.PI / 6;
            const ca = Math.cos(angle), sa = Math.sin(angle);
            for (const [r, c] of [[0,0],[0,1],[1,0],[1,1]] as [number, number][]) {
                const lx = c - 0.5, ly = r - 0.5;
                pos.push([bx + ca*lx - sa*ly, by + sa*lx + ca*ly]);
            }
        }
    const N = w * h * 4;
    const adj = zeroAdj(N);
    const bIdx = (rb: number, cb: number) => (rb * w + cb) * 4;
    // NW/NE/SW/SE index into each cell's own 4 corners, in the same order pos was built above.
    const cornerIdx: Record<'NW'|'NE'|'SW'|'SE', number> = { NW: 0, NE: 1, SW: 2, SE: 3 };

    // Each cell's own 4-cycle (a genuine quad face - no diagonal edges).
    const sides: ['NW'|'NE'|'SW'|'SE', 'NW'|'NE'|'SW'|'SE'][] = [['NW','NE'], ['NW','SW'], ['NE','SE'], ['SW','SE']];
    for (let rb = 0; rb < h; rb++)
        for (let cb = 0; cb < w; cb++) {
            const b = bIdx(rb, cb);
            for (const [a, c] of sides) {
                adj[b+cornerIdx[a]][b+cornerIdx[c]] = 1;
                adj[b+cornerIdx[c]][b+cornerIdx[a]] = 1;
            }
        }

    // Inter-cell connections, keyed by self cell's checkerboard parity then by "dr,dc" (only forward
    // directions, so each neighboring pair of cells is handled once): glue is the single coincident
    // corner pair (merged via quotientBoard below); tri is the one new same-distance edge that closes
    // the triangular gap face (see this function's own doc comment above).
    type Corner = 'NW'|'NE'|'SW'|'SE';
    const CONN: Record<number, Record<string, { glue: [Corner,Corner], tri: [Corner,Corner] }>> = {
        0: {
            '0,1':  { glue: ['SE','SW'], tri: ['NE', 'NW'] },
            '1,0':  { glue: ['SW','NW'], tri: ['SE', 'NE'] },
        },
        1: {
            '0,1':  { glue: ['NE','NW'], tri: ['SE', 'SW'] },
            '1,0':  { glue: ['SE','NE'], tri: ['SW', 'NW'] },
        },
    };
    const interConn: [number, number][] = [];
    for (let rb = 0; rb < h; rb++)
        for (let cb = 0; cb < w; cb++) {
            const b = bIdx(rb, cb);
            const entry = CONN[(rb + cb) % 2];
            for (const [dr, dc] of [[0,1],[1,0]] as [number, number][]) {
                const nrb = rb+dr, ncb = cb+dc;
                if (nrb<0||nrb>=h||ncb<0||ncb>=w) continue;
                const nb = bIdx(nrb, ncb);
                const conn = entry[`${dr},${dc}`];
                interConn.push([b + cornerIdx[conn.glue[0]], nb + cornerIdx[conn.glue[1]]]);
                const i = b + cornerIdx[conn.tri[0]], j = nb + cornerIdx[conn.tri[1]];
                adj[i][j] = 1; adj[j][i] = 1;
            }
        }

    const bc = make(pos, adj);
    return quotientBoard(bc, interConn);
}
