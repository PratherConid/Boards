import {
    type BoardConfig, type FormSelector, assert, type BoardQuad, simpType, Embedding, type Selector,
} from '../types.js';
import type { ClegRandom } from '../random.js';
import { selectTriangle, selectQuad } from '../selectors/evaluate.js';
import { zeroAdj } from '../topology.js';
import { make } from './config.js';
import { quotientBoard } from './transforms.js';

/**
 * Replaces every selected triangle and/or quad (see topology.ts's findSimplices(adj, 2)/findQuads)
 * in `bc` with its own w-sided lattice - a `triangularBoard(w)`-shaped lattice for a triangle
 * (TriForm), a `w`-by-`w` grid for a quad (QuadForm), or, also for a quad, a diagonally-oriented
 * square lattice (QuadDiagForm: a `w`-by-`w` "primary" grid plus a `(w-1)`-by-`(w-1)` "center" grid
 * - one center per primary unit cell, connected only to that cell's own 4 primary corners, so every
 * edge runs diagonally and no primary-primary or center-center edge exists; `w*w + (w-1)*(w-1)`
 * nodes total), or, for a quad, the SAME `w`-by-`w` grid QuadForm builds but with different internal
 * edges: QuadKnightForm connects two grid nodes iff they're a knight's move apart (chess-style: one
 * coordinate differs by 1 and the other by 2), QuadBishopForm iff they're diagonally adjacent (both
 * coordinates differ by exactly 1 - the same direction QuadDiagForm's own primary-to-center edges
 * run in, but directly between grid nodes here, with no extra center nodes) - gluing new corners
 * back to the original vertices and gluing every original edge's own new boundary points together
 * across every lattice that consumes that edge as one of its own sides, regardless of which
 * FormSelector kind that lattice came from - this is what makes a mixed `sels` list meaningful: any
 * two of these sharing an edge still glue seamlessly, since gluing is driven by shared ORIGINAL
 * edges, not by matching kinds (every quad-based kind shares the exact same `w` primary/grid corner
 * nodes along each side - QuadDiagForm's own center nodes are always strictly interior, never on a
 * side). Each element of `sels` is a FormSelector (see its own doc
 * comment, types.ts) naming both which kind to look for AND (via its own optional `sel`)
 * restricting which ones of that kind qualify - `sel` omitted means "every one found, no
 * restriction". `w` is shared by every element of `sels`, since two lattices sharing an edge can
 * only glue node-for-node if their own boundary sequences are the same length. triangleForm/
 * quadForm below are the single-kind special cases, each just calling this with one FormSelector.
 */
export function genericForm(bc: BoardConfig, w: number, sels: FormSelector[], random: ClegRandom): BoardConfig {
    assert(w >= 1, `w must be at least 1, got ${w}`);
    const N = bc.N;
    const embDim = bc.emb.embDim;
    const scale = Math.max(w - 1, 1);
    const scaledPos = bc.emb.pos.map(p => p.map(v => v * scale));

    const isFaceSide = new Set<string>(); // "p,q" (p < q) - an original edge consumed by some face
    const cornerQuot: [number, number][] = []; // [original vertex, its own new lattice corner]
    // canonical "p,q" (p < q) -> one boundary-index getter per face that has this original edge as a
    // side, each already reoriented (see addSide) to run from p (k=0) to q (k=w-1) regardless of
    // that face's own corner order - the single generalization of the old triangleForm's
    // edgeToTriangles and quadForm's edgeToSeqs, now spanning every face of every kind at once.
    const edgeToSeqs = new Map<string, ((k: number) => number)[]>();

    function addSide(p: number, q: number, atK: (k: number) => number) {
        const key = `${Math.min(p, q)},${Math.max(p, q)}`;
        isFaceSide.add(key);
        const oriented = p < q ? atK : (k: number) => atK(w - 1 - k);
        if (!edgeToSeqs.has(key)) edgeToSeqs.set(key, []);
        edgeToSeqs.get(key)!.push(oriented);
    }

    // New nodes' own positions/internal edges, collected face by face (a face's own global index
    // range isn't known ahead of time, since it depends on how many triangles/quads each selector
    // in `sels` selects) - merged into one pos/adj array only once every face has been processed.
    const extraPos: number[][] = [];
    const extraEdges: [number, number][] = [];
    let nextIdx = N;

    // Shared by QuadForm/QuadKnightForm/QuadBishopForm below - each puts the same w-by-w node grid
    // (same corner positions, same corner/boundary gluing) over a selected quad, differing only in
    // which pair-of-cells `dirs` connects: QuadForm's own axis-aligned neighbors, a knight's-move
    // offset, or a diagonal neighbor (see genericForm's own doc comment for what each kind means).
    function buildQuadGridLattice(quads: BoardQuad[], dirs: [number, number][]) {
        const nFace = w * w;
        const localIdx = (i: number, j: number) => i * w + j;
        const denom = (w - 1) * (w - 1);
        for (const { n1: A, n2: B, n3: C, n4: D } of quads) {
            const offset = nextIdx;
            nextIdx += nFace;
            const globalIdx = (i: number, j: number) => offset + localIdx(i, j);
            const cornerA = scaledPos[A], cornerB = scaledPos[B], cornerC = scaledPos[C], cornerD = scaledPos[D];
            for (let i = 0; i < w; i++)
                for (let j = 0; j < w; j++) {
                    const wA = (w - 1 - i) * (w - 1 - j), wB = (w - 1 - i) * j;
                    const wC = i * j, wD = i * (w - 1 - j);
                    extraPos[globalIdx(i, j) - N] = w === 1
                        ? cornerA.map((_, k) => (cornerA[k] + cornerB[k] + cornerC[k] + cornerD[k]) / 4)
                        : cornerA.map((_, k) =>
                            (wA * cornerA[k] + wB * cornerB[k] + wC * cornerC[k] + wD * cornerD[k]) / denom);
                }
            for (let i = 0; i < w; i++)
                for (let j = 0; j < w; j++)
                    for (const [di, dj] of dirs) {
                        const ni = i + di, nj = j + dj;
                        if (ni < 0 || ni >= w || nj < 0 || nj >= w) continue;
                        extraEdges.push([globalIdx(i, j), globalIdx(ni, nj)]);
                    }
            cornerQuot.push(
                [A, globalIdx(0, 0)], [B, globalIdx(0, w - 1)],
                [C, globalIdx(w - 1, w - 1)], [D, globalIdx(w - 1, 0)],
            );
            // Same top/right/bottom/left convention as the old quadForm's own naturalSeq -
            // addSide itself handles the min/max reorientation, so these are always declared
            // running from each side's first-listed corner to its second.
            addSide(A, B, k => globalIdx(0, k));
            addSide(B, C, k => globalIdx(k, w - 1));
            addSide(C, D, k => globalIdx(w - 1, w - 1 - k));
            addSide(D, A, k => globalIdx(w - 1 - k, 0));
        }
    }

    for (const fsel of sels) {
        if (fsel.kind === 'TriForm') {
            const sel = fsel.sel ?? { op: 'all' as const, type: simpType(2) };
            const triangles = selectTriangle(bc.adj, bc.emb.pos, sel, random);
            const nFace = w * (w + 1) / 2;
            const localIdx = (i: number, j: number) => i * (i + 1) / 2 + j;
            const dirs: [number, number][] = [[1, 0], [1, 1], [0, 1], [-1, 0], [-1, -1], [0, -1]];
            for (const { nodes: [A, B, C] } of triangles) {
                const offset = nextIdx;
                nextIdx += nFace;
                const globalIdx = (i: number, j: number) => offset + localIdx(i, j);
                const cornerA = scaledPos[A], cornerB = scaledPos[B], cornerC = scaledPos[C];
                for (let i = 0; i < w; i++)
                    for (let j = 0; j <= i; j++) {
                        const a = w - 1 - i, b = i - j, c = j;
                        extraPos[globalIdx(i, j) - N] = w === 1
                            ? cornerA.map((_, k) => (cornerA[k] + cornerB[k] + cornerC[k]) / 3)
                            : cornerA.map((_, k) => (a * cornerA[k] + b * cornerB[k] + c * cornerC[k]) / (w - 1));
                    }
                for (let i = 0; i < w; i++)
                    for (let j = 0; j <= i; j++)
                        for (const [di, dj] of dirs) {
                            const ni = i + di, nj = j + dj;
                            if (ni < 0 || ni >= w || nj < 0 || nj > ni) continue;
                            extraEdges.push([globalIdx(i, j), globalIdx(ni, nj)]);
                        }
                cornerQuot.push([A, globalIdx(0, 0)], [B, globalIdx(w - 1, 0)], [C, globalIdx(w - 1, w - 1)]);
                addSide(A, B, k => globalIdx(k, 0));
                addSide(A, C, k => globalIdx(k, k));
                addSide(B, C, k => globalIdx(w - 1, k));
            }
        } else if (fsel.kind === 'QuadForm') {
            const sel = fsel.sel ?? { op: 'all' as const, type: 'quad' as const };
            buildQuadGridLattice(selectQuad(bc.adj, bc.emb.pos, sel, random), [[0, 1], [1, 0], [0, -1], [-1, 0]]);
        } else if (fsel.kind === 'QuadKnightForm') {
            const sel = fsel.sel ?? { op: 'all' as const, type: 'quad' as const };
            buildQuadGridLattice(selectQuad(bc.adj, bc.emb.pos, sel, random), [
                [1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2],
            ]);
        } else if (fsel.kind === 'QuadBishopForm') {
            const sel = fsel.sel ?? { op: 'all' as const, type: 'quad' as const };
            buildQuadGridLattice(selectQuad(bc.adj, bc.emb.pos, sel, random), [[1, 1], [1, -1], [-1, 1], [-1, -1]]);
        } else {
            const sel = fsel.sel ?? { op: 'all' as const, type: 'quad' as const };
            const quads = selectQuad(bc.adj, bc.emb.pos, sel, random);
            const nPrimary = w * w;
            const primaryIdx = (i: number, j: number) => i * w + j;
            const centerIdx = (i: number, j: number) => nPrimary + i * (w - 1) + j;
            const nFace = nPrimary + (w - 1) * (w - 1);
            const denom = (w - 1) * (w - 1);
            for (const { n1: A, n2: B, n3: C, n4: D } of quads) {
                const offset = nextIdx;
                nextIdx += nFace;
                const globalPrimary = (i: number, j: number) => offset + primaryIdx(i, j);
                const globalCenter = (i: number, j: number) => offset + centerIdx(i, j);
                const cornerA = scaledPos[A], cornerB = scaledPos[B], cornerC = scaledPos[C], cornerD = scaledPos[D];
                // Same bilinear interpolant QuadForm's own branch above uses, just also sampled at
                // each cell's own (i+0.5, j+0.5) center below - a bilinear function's average over a
                // unit cell's 4 corners equals its own value at that cell's center, so this gives the
                // same position a plain average of the 4 surrounding primary points would.
                const bilinear = (i: number, j: number) => {
                    const wA = (w - 1 - i) * (w - 1 - j), wB = (w - 1 - i) * j;
                    const wC = i * j, wD = i * (w - 1 - j);
                    return w === 1
                        ? cornerA.map((_, k) => (cornerA[k] + cornerB[k] + cornerC[k] + cornerD[k]) / 4)
                        : cornerA.map((_, k) =>
                            (wA * cornerA[k] + wB * cornerB[k] + wC * cornerC[k] + wD * cornerD[k]) / denom);
                };
                for (let i = 0; i < w; i++)
                    for (let j = 0; j < w; j++)
                        extraPos[globalPrimary(i, j) - N] = bilinear(i, j);
                for (let i = 0; i < w - 1; i++)
                    for (let j = 0; j < w - 1; j++)
                        extraPos[globalCenter(i, j) - N] = bilinear(i + 0.5, j + 0.5);
                // Every edge is primary-to-center (diagonal) - no primary-primary or center-center
                // edge exists, unlike QuadForm's own axis-aligned grid above.
                for (let i = 0; i < w - 1; i++)
                    for (let j = 0; j < w - 1; j++) {
                        extraEdges.push([globalCenter(i, j), globalPrimary(i, j)]);
                        extraEdges.push([globalCenter(i, j), globalPrimary(i + 1, j)]);
                        extraEdges.push([globalCenter(i, j), globalPrimary(i, j + 1)]);
                        extraEdges.push([globalCenter(i, j), globalPrimary(i + 1, j + 1)]);
                    }
                cornerQuot.push(
                    [A, globalPrimary(0, 0)], [B, globalPrimary(0, w - 1)],
                    [C, globalPrimary(w - 1, w - 1)], [D, globalPrimary(w - 1, 0)],
                );
                addSide(A, B, k => globalPrimary(0, k));
                addSide(B, C, k => globalPrimary(k, w - 1));
                addSide(C, D, k => globalPrimary(w - 1, w - 1 - k));
                addSide(D, A, k => globalPrimary(w - 1 - k, 0));
            }
        }
    }

    const totalN = nextIdx;
    const pos: number[][] = new Array(totalN);
    for (let i = 0; i < N; i++) pos[i] = scaledPos[i];
    for (let i = N; i < totalN; i++) pos[i] = extraPos[i - N];

    const adj = zeroAdj(totalN);
    for (let i = 0; i < N; i++)
        for (let j = i + 1; j < N; j++) {
            if (!bc.adj[i][j] || isFaceSide.has(`${i},${j}`)) continue;
            adj[i][j] = 1;
            adj[j][i] = 1;
        }
    for (const [a, b] of extraEdges) {
        adj[a][b] = 1;
        adj[b][a] = 1;
    }

    const quot: [number, number][] = [...cornerQuot];
    for (const seqs of edgeToSeqs.values()) {
        if (seqs.length < 2) continue;
        for (let s = 1; s < seqs.length; s++)
            for (let k = 0; k < w; k++) quot.push([seqs[0](k), seqs[s](k)]);
    }

    const combined = make(new Embedding(embDim, pos), adj);
    return quotientBoard(combined, quot);
}

/**
 * Replaces every triangle (3 mutually-adjacent, distinct vertices - see topology.ts's
 * findSimplices(adj, 2)) in `bc` with a `triangularBoard(w)`-shaped lattice - the single-kind
 * special case of genericForm (see its own doc comment). `sel`, if given, restricts this to only
 * the triangles it selects (evaluated against `bc`'s own adj/pos) - every other triangle is left
 * untouched, as if it didn't exist (its own sides stay plain edges, even where they'd otherwise
 * have been consumed by/glued to a selected triangle's new subdivided boundary).
 */
export function triangleForm(bc: BoardConfig, w: number, random: ClegRandom, sel?: Selector): BoardConfig {
    return genericForm(bc, w, [{ kind: 'TriForm', sel }], random);
}

/**
 * Replaces every quad (4 distinct vertices forming a cycle with no diagonal edges - see
 * topology.ts's findQuads) in `bc` with a `w`-by-`w` grid - the single-kind special case of
 * genericForm (see its own doc comment), the same way triangleForm is. `sel`, if given, restricts
 * this to only the quads it selects (evaluated against `bc`'s own adj/pos) - every other quad is
 * left untouched, as if it didn't exist (its own sides stay plain edges, even where they'd otherwise
 * have been consumed by/glued to a selected quad's new subdivided boundary).
 */
export function quadForm(bc: BoardConfig, w: number, random: ClegRandom, sel?: Selector): BoardConfig {
    return genericForm(bc, w, [{ kind: 'QuadForm', sel }], random);
}

/**
 * Replaces every quad (4 distinct vertices forming a cycle with no diagonal edges - see
 * topology.ts's findQuads) in `bc` with a diagonally-oriented `w`-by-`w` square lattice - the
 * single-kind special case of genericForm (see its own doc comment), the same way quadForm is.
 * `sel`, if given, restricts this to only the quads it selects (evaluated against `bc`'s own
 * adj/pos) - every other quad is left untouched, as if it didn't exist.
 */
export function quadDiagForm(bc: BoardConfig, w: number, random: ClegRandom, sel?: Selector): BoardConfig {
    return genericForm(bc, w, [{ kind: 'QuadDiagForm', sel }], random);
}

/**
 * Replaces every quad (4 distinct vertices forming a cycle with no diagonal edges - see
 * topology.ts's findQuads) in `bc` with the same `w`-by-`w` grid quadForm builds, but connecting two
 * grid nodes iff they're a knight's move apart instead of axis-adjacent - the single-kind special
 * case of genericForm (see its own doc comment), the same way quadForm is. `sel`, if given,
 * restricts this to only the quads it selects (evaluated against `bc`'s own adj/pos) - every other
 * quad is left untouched, as if it didn't exist.
 */
export function quadKnightForm(bc: BoardConfig, w: number, random: ClegRandom, sel?: Selector): BoardConfig {
    return genericForm(bc, w, [{ kind: 'QuadKnightForm', sel }], random);
}

/**
 * Replaces every quad (4 distinct vertices forming a cycle with no diagonal edges - see
 * topology.ts's findQuads) in `bc` with the same `w`-by-`w` grid quadForm builds, but connecting two
 * grid nodes iff they're diagonally adjacent instead of axis-adjacent - the single-kind special case
 * of genericForm (see its own doc comment), the same way quadForm is. `sel`, if given, restricts
 * this to only the quads it selects (evaluated against `bc`'s own adj/pos) - every other quad is
 * left untouched, as if it didn't exist.
 */
export function quadBishopForm(bc: BoardConfig, w: number, random: ClegRandom, sel?: Selector): BoardConfig {
    return genericForm(bc, w, [{ kind: 'QuadBishopForm', sel }], random);
}
