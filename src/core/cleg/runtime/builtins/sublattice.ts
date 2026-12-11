import type { ClegValue } from '../clegBase.js';
import { latticeSize, checkBoardSize } from '../limits.js';
import { NUMBER_TYPE, type BuiltinContext } from './types.js';
import { zeroAdj } from '../topology.js';
import { make } from '../boards/config.js';
import { Embedding } from '../types.js';

// Parses/validates `boundsVal` into per-dimension `lo`/`dims` - shared by every subHcublatB
// overload's own construction function (buildSubHcublat/buildSubHcublatCustomAdj below), since this
// part of the semantics (see buildSubHcublat's own doc comment on the exact rounding rule) is
// identical between them; everything downstream of this - how nodes survive, how edges form - is
// not, which is why the two don't share a single combined construction function.
function parseHcublatBounds(boundsVal: ClegValue): { lo: number[]; dims: number[] } {
    const boundsArr = (boundsVal as { value: ClegValue[] }).value;
    const k = boundsArr.length;
    if (k === 0) throw new Error(`cleg: 'subHcublatB' bounds must be non-empty`);
    const lo = new Array<number>(k);
    const dims = new Array<number>(k);
    boundsArr.forEach((pairVal, i) => {
        const pair = (pairVal as { value: ClegValue[] }).value;
        if (pair.length !== 2)
            throw new Error(`cleg: 'subHcublatB' bounds[${i}] must have exactly 2 entries (lower, upper), got ${pair.length}`);
        // `lo`/`hi` need not themselves be integers - rounded to the nearest integer lattice
        // point INWARD (lo up, hi down) before use, so e.g. `[0.5, 2.5]` becomes the integer
        // range `[1, 2]`, not an error.
        const a = Math.ceil((pair[0] as { value: number }).value);
        const b = Math.floor((pair[1] as { value: number }).value);
        if (a > b)
            throw new Error(
                `cleg: 'subHcublatB' bounds[${i}] has no integer lattice point in range after ` +
                `rounding (lower up, upper down), got [${a}, ${b}]`);
        lo[i] = a;
        dims[i] = b - a + 1;
    });
    return { lo, dims };
}

// Full-lattice flat index -> per-dimension local coordinates (0..dims[i]-1) - shared by
// buildSubHcublat/buildSubHcublatCustomAdj's own point-enumeration loops below.
function coordsFromFlatIndex(n: number, dims: number[]): number[] {
    const coords = new Array<number>(dims.length);
    for (let i = 0; i < dims.length; i++) { coords[i] = n % dims[i]; n = Math.floor(n / dims[i]); }
    return coords;
}

// Recenters `pos` in place, per dimension, so its own bounding box (over exactly the surviving
// nodes, NOT `bounds` itself) is centered at the origin - shared by buildSubHcublat/
// buildSubHcublatCustomAdj's own final step, since `cond`/`adjFn` may keep a shape nowhere near
// centered within the hyperrectangle they were given. No-op when `pos` is empty.
function recenterPositions(pos: number[][], k: number): void {
    const N = pos.length;
    if (N === 0) return;
    const mid = new Array<number>(k);
    for (let i = 0; i < k; i++) {
        let minC = pos[0][i];
        let maxC = pos[0][i];
        for (let j = 1; j < N; j++) {
            if (pos[j][i] < minC) minC = pos[j][i];
            if (pos[j][i] > maxC) maxC = pos[j][i];
        }
        mid[i] = (minC + maxC) / 2;
    }
    for (const p of pos) for (let i = 0; i < k; i++) p[i] -= mid[i];
}

// The general construction shared by `subHcublatB(bounds, cond)`/`subHcublatB(bounds, cond, econd)`
// - a "sub-region" of an N-dimensional hypercubical lattice. `bounds` (see parseHcublatBounds
// above) describes the bounding hyperrectangle; `cond` decides which lattice points inside it
// actually become nodes, called once per candidate point (as that point's own N coordinates, a
// `number[]`) via callUserFunction - the reason `funcs` is threaded through BuiltinFunction's own
// `call` signature in the first place. `econd` gates which of the resulting structural grid edges
// (connecting points whose coordinates differ by exactly 1 in exactly one dimension) actually get
// added - called once per structural edge CANDIDATE between two surviving points, as their own two
// N-dim coordinate arrays (lower-coordinate point first, a canonical order so the result is a valid
// symmetric adjacency regardless of whether `econd` itself is symmetric). Surviving nodes keep
// their own lattice coordinates, re-centered (see below), as their N-dim embedding position - same
// convention, and the same full-lattice-index/stride bookkeeping to avoid an O(survivors^2)
// adjacency scan, as boards/grids.ts's own hypercuboidBoard, just over an explicit
// per-dimension [lo, hi] rather than always starting at 0 - unlike hypercuboidBoard, the
// re-centering (see the end of this function) is computed from the SURVIVING nodes' own bounding
// box, not from `bounds` itself, since `cond` may keep a shape nowhere near centered within the
// hyperrectangle it was given.
export function buildSubHcublat(
    boundsVal: ClegValue, condVal: ClegValue, econd: (a: number[], b: number[]) => boolean, globals: BuiltinContext,
): ClegValue {
    const { lo, dims } = parseHcublatBounds(boundsVal);
    const k = lo.length;
    // `condVal` may be a plain top-level-function reference OR a partial application (e.g.
    // `goDeskCond(l, w, h, fw, fh, in, #)`) closing over everything but the one open `number[]`
    // position - fillHoles interleaves `pointArg` into whichever slot that is, rather than
    // assuming `fn`'s own full parameter list is just `[pointArg]` (it was, for a plain
    // reference, but not in general once `cond` can be a closure).
    const cond = condVal as Extract<ClegValue, { kind: 'func' }>;

    const strides = new Array<number>(k);
    strides[0] = 1;
    for (let i = 1; i < k; i++) strides[i] = strides[i - 1] * dims[i - 1];
    const fullN = latticeSize(dims);

    // Only surviving (cond-kept) nodes get a board index (compacted, in ascending
    // full-lattice-index order) - boardIdxOf maps a full-lattice index to that compacted index,
    // absent for a point cond rejected.
    const boardIdxOf = new Map<number, number>();
    const survivingLocal: number[][] = [];
    const pos: number[][] = [];
    for (let n = 0; n < fullN; n++) {
        const local = coordsFromFlatIndex(n, dims);
        const point = local.map((c, i) => c + lo[i]);
        const pointArg: ClegValue = {
            kind: 'array', elem: NUMBER_TYPE, value: point.map(v => ({ kind: 'number', value: v })),
        };
        const keep = (globals.invoke(cond, [pointArg]) as { value: boolean }).value;
        if (!keep) continue;
        boardIdxOf.set(n, survivingLocal.length);
        survivingLocal.push(local);
        checkBoardSize(pos.length + 1);
        pos.push(point);
    }
    const N = survivingLocal.length;

    // Only the delta=+1 direction is scanned (rather than both +1/-1, as a "does A have neighbor B"
    // check alone would need) - each structural edge is a candidate exactly once this way, in a
    // canonical (lower-coordinate-first) order, with `econd`'s own verdict mirrored into both
    // adjacency cells.
    const adj = zeroAdj(N);
    for (let bi = 0; bi < N; bi++) {
        const local = survivingLocal[bi];
        for (let i = 0; i < k; i++) {
            const nc = local[i] + 1;
            if (nc >= dims[i]) continue;
            const nlocal = local.slice();
            nlocal[i] = nc;
            const flat = nlocal.reduce((s, c, j) => s + c * strides[j], 0);
            const nbi = boardIdxOf.get(flat);
            if (nbi === undefined) continue;
            if (!econd(pos[bi], pos[nbi])) continue;
            adj[bi][nbi] = 1;
            adj[nbi][bi] = 1;
        }
    }

    recenterPositions(pos, k);
    return { kind: 'egr', value: make(new Embedding(k, pos), adj) };
}

// Builds a plain JS `(a, b) => boolean` callback out of a cleg `func`-typed `econdVal`, evaluated
// the same way buildSubHcublat's own `cond` already is (callUserFunction/fillHoles, since it may be
// a partial application) - shared by subHcublatB's econd overload only; the plain 2-arg overload
// never calls this, passing a trivial `() => true` (every structural edge kept) straight to
// buildSubHcublat instead.
export function econdCallback(econdVal: ClegValue, globals: BuiltinContext): (a: number[], b: number[]) => boolean {
    const econd = econdVal as Extract<ClegValue, { kind: 'func' }>;
    return (a, b) => {
        const aArg: ClegValue = { kind: 'array', elem: NUMBER_TYPE, value: a.map(v => ({ kind: 'number', value: v })) };
        const bArg: ClegValue = { kind: 'array', elem: NUMBER_TYPE, value: b.map(v => ({ kind: 'number', value: v })) };
        return (globals.invoke(econd, [aArg, bArg]) as { value: boolean }).value;
    };
}

// The construction behind `subHcublatB`'s third, `adjFn` overload - deliberately a SEPARATE
// function from buildSubHcublat above, not another parameter threaded into it, because it discards
// that function's whole structural-edge notion rather than merely gating it: `cond` still decides
// which lattice points become nodes (via parseHcublatBounds + callUserFunction, same as
// buildSubHcublat's own), but adjacency comes ENTIRELY from `adjFn` - the cubical lattice's own
// "differs by 1 in one dimension" structure plays no role in which edges exist. `adjFn(point)`
// names, for one surviving node, the exact list of OTHER points (as their own absolute
// coordinates) it should connect to; each is looked up directly by coordinate (not by full-lattice
// index/stride, since a named target may be anywhere, not just adjacent in the structural sense) -
// a target that doesn't match any surviving node (out of `bounds`, cond-rejected, non-integer, or
// simply not a real point) is silently skipped, and naming a node's own coordinates back is
// silently ignored too (no self-loops). Every edge `adjFn` names is added as undirected (mirrored
// into both adjacency cells) regardless of whether the target's own adjFn(...) call names it back -
// the caller only has to decide once, from either endpoint. Re-centering matches buildSubHcublat's
// own (see its doc comment).
export function buildSubHcublatCustomAdj(
    boundsVal: ClegValue, condVal: ClegValue, adjFn: (point: number[]) => number[][], globals: BuiltinContext,
): ClegValue {
    const { lo, dims } = parseHcublatBounds(boundsVal);
    const k = lo.length;
    const cond = condVal as Extract<ClegValue, { kind: 'func' }>;

    const fullN = latticeSize(dims);

    // Surviving nodes, keyed by their own absolute coordinates (joined into a string) rather than
    // by full-lattice index - `adjFn` names neighbors by coordinate, which (unlike a structural
    // edge candidate) may fall anywhere, not just at a fixed stride offset from the current point.
    const boardIdxOfPoint = new Map<string, number>();
    const pos: number[][] = [];
    for (let n = 0; n < fullN; n++) {
        const local = coordsFromFlatIndex(n, dims);
        const point = local.map((c, i) => c + lo[i]);
        const pointArg: ClegValue = {
            kind: 'array', elem: NUMBER_TYPE, value: point.map(v => ({ kind: 'number', value: v })),
        };
        const keep = (globals.invoke(cond, [pointArg]) as { value: boolean }).value;
        if (!keep) continue;
        boardIdxOfPoint.set(point.join(','), pos.length);
        checkBoardSize(pos.length + 1);
        pos.push(point);
    }
    const N = pos.length;

    const adj = zeroAdj(N);
    for (let bi = 0; bi < N; bi++) {
        for (const target of adjFn(pos[bi])) {
            const nbi = boardIdxOfPoint.get(target.join(','));
            if (nbi === undefined || nbi === bi) continue;
            adj[bi][nbi] = 1;
            adj[nbi][bi] = 1;
        }
    }

    recenterPositions(pos, k);
    return { kind: 'egr', value: make(new Embedding(k, pos), adj) };
}

// Builds a plain JS `(point) => number[][]` callback out of a cleg `func`-typed `adjFnVal` -
// evaluated the same closure-aware way econdCallback's own is, but converts its return VALUE (a
// cleg `number[][]`) back into a plain nested array rather than just unwrapping a `bool`. Shared by
// subHcublatB's adjFn overload only.
export function adjFnCallback(adjFnVal: ClegValue, globals: BuiltinContext): (point: number[]) => number[][] {
    const adjFn = adjFnVal as Extract<ClegValue, { kind: 'func' }>;
    return (point) => {
        const pointArg: ClegValue = {
            kind: 'array', elem: NUMBER_TYPE, value: point.map(v => ({ kind: 'number', value: v })),
        };
        const result = globals.invoke(adjFn, [pointArg]) as { value: ClegValue[] };
        return result.value.map(inner =>
            (inner as { value: ClegValue[] }).value.map(v => (v as { value: number }).value));
    };
}
