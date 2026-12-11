import { assert } from '../types.js';
import { zeroAdj, mergeBoards } from '../topology.js';

/**
 * Exhaustively searches for the "edge glue" relationship a `*FractalDescr()` function needs (see
 * `GlueEntry`'s own doc comment for what an entry means): for each base edge `(i, j)`, the unique
 * pair of other base edges - `(m1, m2)` within the copy at `i`, `(n1, n2)` within the copy at `j` -
 * whose `S_i`/`S_j`-transformed endpoints coincide two-for-two. There is no closed-form shortcut for
 * this relation in general (see nodeEdgeMergeFlakeRec()'s own doc comment for what `S_i` means) -
 * this is exactly the kind of search that originally found each shape's own relation by hand,
 * generalized to run (and be cached) once per shape instead of hand-transcribing its output.
 */
export function computeFlakeGlue(
    verts: number[][], edges: [number, number][], r: number, c: number,
): [number, number, number, number, number, number][] {
    const dist = (a: number[], b: number[]) => Math.hypot(...a.map((x, k) => x - b[k]));
    const transform = (i: number, m: number) => verts[m].map((x, k) => r * x + c * verts[i][k]);

    const glue: [number, number, number, number, number, number][] = [];
    for (const [i, j] of edges) {
        const matches: [number, number, number, number][] = [];
        for (const [m1, m2] of edges)
            for (const [ma, mb] of [[m1, m2], [m2, m1]] as [number, number][])
                for (const [n1, n2] of edges)
                    for (const [na, nb] of [[n1, n2], [n2, n1]] as [number, number][])
                        if (dist(transform(i, ma), transform(j, na)) < 1e-9
                            && dist(transform(i, mb), transform(j, nb)) < 1e-9)
                            matches.push([ma, mb, na, nb]);

        // Dedupe representations that differ only by swapping (ma,mb)<->(na,nb) together.
        const seen = new Set<string>();
        const canon: [number, number, number, number][] = [];
        for (const [ma, mb, na, nb] of matches) {
            const key = `${ma},${mb},${na},${nb}`, mirrorKey = `${mb},${ma},${nb},${na}`;
            if (seen.has(key) || seen.has(mirrorKey)) continue;
            seen.add(key);
            canon.push([ma, mb, na, nb]);
        }
        assert(canon.length === 1,
            `computeFlakeGlue: expected exactly one glue relation for edge (${i},${j}), found ${canon.length}`);
        glue.push([i, j, ...canon[0]]);
    }
    return glue;
}

/**
 * Exhaustively searches for the "node glue" relationship a `*FractalDescr()` function needs (its own
 * non-multiple-of-4 case for regularPolygonFractalDescr() - see `GlueEntry`'s own doc comment for
 * what an entry means): for each base edge `(i, j)`, the unique pair of vertices `(m, p)` - `m`
 * within the copy at `i`, `p` within the copy at `j` - whose `S_i`/`S_j`-transformed positions
 * coincide. Unlike computeFlakeGlue()'s own edge-to-edge (2-point) search, this is a single-point
 * search: node-merge copies share exactly one point per base edge, not a whole growing edge, so
 * there is no second point to match and no chain to track (see nodeEdgeMergeFlakeRec()'s own doc
 * comment).
 */
export function computeNodeGlue(
    verts: number[][], edges: [number, number][], r: number, c: number,
): [number, number, number, number][] {
    const dist = (a: number[], b: number[]) => Math.hypot(...a.map((x, k) => x - b[k]));
    const transform = (i: number, m: number) => verts[m].map((x, k) => r * x + c * verts[i][k]);

    const glue: [number, number, number, number][] = [];
    for (const [i, j] of edges) {
        const matches: [number, number][] = [];
        for (let m = 0; m < verts.length; m++)
            for (let p = 0; p < verts.length; p++)
                if (dist(transform(i, m), transform(j, p)) < 1e-9) matches.push([m, p]);
        assert(matches.length === 1,
            `computeNodeGlue: expected exactly one node-glue relation for edge (${i},${j}), found ${matches.length}`);
        glue.push([i, j, ...matches[0]]);
    }
    return glue;
}

/**
 * One sub-copy of a "flake" fractal, attached at recursion level n>1 via the map `S(x) = scale*x +
 * shift*parentScale` (see nodeEdgeMergeFlakeRec()'s own doc comment for the full derivation of that
 * `parentScale` factor). `scale` plays the same role the old shared `r` coefficient used to (how much
 * this copy shrinks relative to its immediate parent), and `shift` the same role `c*leafPos[i]` used
 * to (how far it sits from the parent's own origin, here measured in units of the parent's own scale
 * rather than tied to any particular leaf vertex) - but both are now picked independently per
 * sub-copy instead of being forced to a single shared ratio, so sub-copies may differ in size and
 * position with no relationship required between them.
 */
export interface SubDescr {
    scale: number;
    shift: number[];
}

/**
 * A "glue object type" - the generalization of "a single node" or "a growing edge" to a shared
 * region with any number of reference points (1 for a node, 2 for an edge; nothing here uses more
 * than 2 yet, but nothing about the mechanism assumes that count is fixed or small). A glue object
 * is entirely COMBINATORIAL: it never touches position, scale, or orientation, only leaf-vertex
 * indices - which is exactly what lets the SAME object correctly handle a reflected or rotated
 * attachment (see `centralPentagonFractalDescr()`'s own central copy, `scale = -r`) with no
 * special-casing at all - see `step()`'s own doc comment below for the full argument.
 *
 * A glue object type is fully characterized by its own `step` function (below) - the generalization
 * of what earlier revisions of this design called `edgeLevelUpMap`/`nodeLevelUpMap`, written by hand,
 * per object, AD HOC: there is deliberately no shared derivation scaffold underneath it. (An earlier
 * attempt here built one around a fixed "reselect one of my own N named reference points" primitive -
 * it correctly handled a single point and a growing edge, since for both of those every sub-piece's
 * own attachment point HAPPENS to coincide with one of the object's own reference points, but that's
 * a coincidence of those two specific shapes, not a general fact: a Menger-sponge-style growing
 * FACE's own sub-squares are mostly edge-midpoint/interior pieces whose attachment point does NOT
 * coincide with any of the face's 4 corners at all, so no fixed reselection primitive can express it
 * - see git history for that attempt and why it doesn't generalize. A second attempt collapsed `step`
 * into a single `addresses(vertices, depth)` function that recursed across ALL depths internally -
 * also not what's specified below: the whole point of splitting `step` out on its own is that it only
 * ever describes ONE recursion level (level `i` to level `i+1`), with the repetition across however
 * many levels the outer shape actually needs left entirely to `glueObjectAddresses()`, generic shared
 * code that has nothing to do with any particular object - see git history for that attempt too.)
 *
 * `step(tags)` performs exactly one recursion step: given the CURRENT leaf-vertex tags realizing this
 * object's own reference points (see `glueObjectAddresses()`'s own doc comment for where these come
 * from and how they compose across levels), returns, for EACH of this object's own sub-pieces (a
 * fixed, ad hoc, per-object list - e.g. `EDGE_GLUE_OBJECT`'s own 2), which outer sub-slot to chase
 * into (`subSlot`) and that sub-piece's own tags one level deeper (`tags`) - each either literally one
 * of the CURRENT tags (an inherited reference point) or a brand-new leaf-vertex value introduced by
 * this object's own hard-coded, per-shape knowledge (a freshly-appearing one, e.g. a growing face's
 * own edge-midpoint - not needed by either object below, but exactly the freedom a future one would
 * use).
 *
 * Must be PURELY combinatorial - never look at position, scale, or orientation, only leaf-vertex
 * indices - which is exactly what lets the SAME function correctly handle a REFLECTED sub-copy
 * (`centralPentagonFractalDescr()`'s own central copy, `scale = -r`) with no orientation-awareness at
 * all: which sub-piece chases into which slot, and with which tags, is a property of the ABSTRACT
 * object, never of how that slot happens to be positioned/oriented in real space (see
 * `EDGE_GLUE_OBJECT`'s own doc comment for a worked explanation of why this specific function has
 * that property). Verified against the pre-generalization, hand-derived mechanism for every existing
 * shape - including the reflected-pentagon case - via an independent scratch reimplementation before
 * this file was updated; see git history.
 */
export interface GlueObjectType {
    step(tags: number[]): { subSlot: number; tags: number[] }[];
}

/**
 * The trivial, 1-point glue object: no growth, ever - at every level, the object has exactly one
 * sub-piece, chasing into its own single tag with that SAME tag unchanged. This subsumes the
 * pre-generalization `nodeLevelUpMap`'s self-chase convention (leaf vertex `v` exposed as corner `v`
 * maps to `[v, v]`, i.e. exactly this object's own single step, instantiated with `tags = [v]`) and
 * `nodeGlueMap`'s own single-point merges alike - see `GlueEntry`'s own doc comment for this object's
 * use in full.
 */
export const POINT_GLUE_OBJECT: GlueObjectType = {
    step(tags) {
        const [v] = tags;
        return [{ subSlot: v, tags: [v] }];
    },
};

/**
 * The 2-point "growing edge" glue object: each level, the edge splits into 2 sub-pieces - the first
 * tag's own copy of the SAME edge (both tags unchanged), then the second tag's own copy (also
 * unchanged). Subsumes the pre-generalization `growingEdgeLevelUpMap()`'s auto-derived
 * `[[P, P, Q], [Q, P, Q]]` pattern, generalized to work for ANY pair of leaf vertices (not just a
 * glue-map entry's own key) - which is exactly what lets `centralPentagonFractalDescr()`'s reflected
 * central copy reuse this SAME object with no special-casing: this function never distinguishes
 * "which side is canonical" - only "the first tag's own copy" vs "the second tag's own copy", a
 * distinction that survives a 180-degree rotation (a scalar `scale < 0`) untouched, unlike an earlier,
 * single-segment self-referential attempt this session tried before landing on this pattern, which
 * broke under exactly that reflection (see git history).
 */
export const EDGE_GLUE_OBJECT: GlueObjectType = {
    step(tags) {
        const [c, d] = tags;
        return [{ subSlot: c, tags: [c, d] }, { subSlot: d, tags: [c, d] }];
    },
};

/**
 * Applies a glue object's own single-step `step()` function repeatedly - GENERIC, shared code, common
 * to every object, that has nothing to do with any particular object's own logic - to enumerate, in a
 * fixed, self-consistent order, every address (see `SubFlakeResult`'s own doc comment for what an
 * address is) realizing `object`'s own structure, instantiated with `tags` (this object's own current
 * reference points, given as leaf-vertex indices of the shape it's being glued within), at recursion
 * depth `depth`. The result is directly valid as a set of keys into an order-`depth` instance's own
 * `labels` map.
 *
 * Base case (`depth === 1`): tag `i` IS leaf vertex `tags[i]`, in order. Recursive case: call
 * `object.step(tags)` ONCE for this level, then concatenate, in that call's own return order, each
 * sub-piece's own full address list (one level shallower, instantiated with its own one-step-deeper
 * tags), each address prefixed by the sub-piece's own chased slot.
 */
function glueObjectAddresses(object: GlueObjectType, tags: number[], depth: number): string[] {
    if (depth === 1) return tags.map(String);
    const addrs: string[] = [];
    for (const { subSlot, tags: childTags } of object.step(tags)) {
        const childAddrs = glueObjectAddresses(object, childTags, depth - 1);
        addrs.push(...childAddrs.map(a => `${subSlot},${a}`));
    }
    return addrs;
}

/**
 * One entry of a `FractalDescr`'s own `glueMap`: sub-copy `P`'s own realization of `object`
 * (instantiated with `selfVertices`) coincides with sub-copy `Q`'s own realization (instantiated with
 * `otherVertices`), point-for-point IN ARRAY ORDER - `selfVertices[i]` glues to `otherVertices[i]`,
 * for every `i`. `otherVertices` is expected to already be arranged in whatever order realizes that
 * correspondence (e.g. reversed relative to `selfVertices`, for an edge glued "backwards" - see
 * `centralPentagonFractalDescr()` for a worked example: `otherVertices = [b, a]` where
 * `selfVertices = [a, b]`).
 *
 * Subsumes the pre-generalization `edgeGlueMap`'s `[C, D, E, F]` (`object = EDGE_GLUE_OBJECT`,
 * `selfVertices = [C, D]`, `otherVertices = [E, F]`) and `nodeGlueMap`'s `[m, p]`
 * (`object = POINT_GLUE_OBJECT`, `selfVertices = [m]`, `otherVertices = [p]`) as two instances of one
 * uniform mechanism - see `FractalDescr`'s own doc comment.
 */
export interface GlueEntry {
    object: GlueObjectType;
    selfVertices: number[];
    otherVertices: number[];
}

/**
 * Static description of a "flake" fractal shape, independent of recursion order - everything
 * nodeEdgeMergeFlakeRec() needs to build any order, bundled so each exported `*Flake()` function only
 * has to build/cache one of these per shape (see buildFractal()) rather than threading every piece
 * through by hand.
 *
 * `leafPos`/`leafConn` are the base graph itself (the n=1 case): unit-edge leaf-vertex positions and
 * their connectivity. `subDescr` has one entry per sub-copy attached at n>1 (see SubDescr's own doc
 * comment) - the FIRST `leafPos.length` entries correspond 1:1 to leaf vertices, in order (`subDescr`
 * index `i` is "the copy attached near leaf vertex `i`", by convention - every shape here follows it,
 * but nodeEdgeMergeFlakeRec() itself never assumes it; see its own doc comment). `subDescr` MAY have
 * further entries beyond that (e.g. regularPolygonFractalDescr()'s own optional central copy) - these
 * are purely auxiliary internal structure with no leaf vertex of their own, so they're never exposed
 * as one of this shape's own attachment points, only ever referenced as one side of a `glueMap` entry
 * (below).
 *
 * `glueMap` keys every glued pair `(P, Q)` - a pair of `subDescr` indices, not necessarily a
 * `leafConn` edge (an auxiliary entry like a central copy has no `leafConn` edges of its own at all,
 * only a `glueMap` entry) - to a `GlueEntry`: WHICH kind of region is shared (`GlueEntry.object`, e.g.
 * a single point or a whole growing edge) and WHICH of each sub-copy's own leaf vertices realize it
 * (`selfVertices`/`otherVertices`). This single map replaces what used to be four separate maps
 * (`edgeGlueMap`/`nodeGlueMap`/`edgeLevelUpMap`/`nodeLevelUpMap`) - see `GlueEntry`'s own doc comment
 * for how `POINT_GLUE_OBJECT` recovers `nodeGlueMap`'s old behavior and `EDGE_GLUE_OBJECT` recovers
 * `edgeGlueMap`'s, and `GlueObjectType`'s own doc comment for how the growing-chain/self-chase
 * machinery those relied on (`edgeLevelUpMap`/`nodeLevelUpMap`) is now just `GlueEntry.object`'s own
 * `addresses()` function, evaluated fresh whenever needed rather than cached per shape.
 * `selfVertices`/`otherVertices` are found by exhaustive search (`computeFlakeGlue()`/
 * `computeNodeGlue()`) over `leafPos`/`leafConn`, since there is no general closed-form shortcut for
 * either relation.
 *
 * `globalScale`: the overall board at recursion order `n` is built at scale `globalScale ** (n - 1)`
 * (see buildFractal()) - chosen so that leaf-level (deepest, order-1) copies always come out unit
 * edge length, however deep `n` goes.
 */
export interface FractalDescr {
    leafPos: number[][];
    leafConn: [number, number][];
    subDescr: SubDescr[];
    glueMap: Map<string, GlueEntry>;
    globalScale: number;
}

/**
 * An ADDRESS identifies one node of an order-`n` `SubFlakeResult` by the exact chase-path used to
 * reach it: a string `"s1,s2,...,s(n-1),v"` (`si` = which `subDescr` slot was chosen at each of the
 * `n-1` recursive steps, `v` = the leaf vertex reached at the bottom; the `n=1` case is just `"v"`).
 * Distinct addresses can - and very often do - land on the SAME merged node (e.g. two leaf vertices
 * that get glued together transitively through several levels), which is exactly why
 * `SubFlakeResult.labels` is a MAP (address -> node index), not the other way around: an address
 * always denotes exactly one node, but a node may answer to many addresses.
 *
 * Mirrors nodeEdgeMergeFlakeRec()'s pre-generalization `corners`/`edgeChains` fields, both now fully
 * recoverable from `labels` alone via `glueObjectAddresses()` (a leaf-level corner `v`'s address, at
 * depth `n`, is `glueObjectAddresses(POINT_GLUE_OBJECT, [v], n)[0]`; a growing edge's own chain is
 * `glueObjectAddresses(EDGE_GLUE_OBJECT, [c, d], n)` in order) - so there is no need to track either
 * separately any more.
 */
interface SubFlakeResult {
    pos: number[][];
    adj: Uint8Array[];
    labels: Map<string, number>;
}

/**
 * Recursive core shared by every "flake" fractal board built this way: n=1 is the base graph itself
 * (`descr.leafPos`/`descr.leafConn`, unit edge length); n>1 recurses into one order-(n-1) copy per
 * `descr.subDescr` entry, positioned by the map `S_i(x) = subDescr[i].scale*x +
 * subDescr[i].shift*scale` - `S_i` takes THIS call's own leaf-space positions (`x` ranging over
 * `descr.leafPos`, the same fixed set at every recursion depth) and produces the positions of the
 * shrunk copy attached via slot `i`, e.g. `S_i(leafPos[j])` is where that copy's own version of leaf
 * vertex `j` ends up. No rotation, ever, at any slot or level.
 *
 * `scale`/`offset` are this call's own accumulated affine transform `T(x) = scale*x + offset`,
 * mapping `leafPos` into this call's own actual `pos` (`pos[j] = scale*leafPos[j] + offset` at the
 * base case). A child built from slot `i` gets `childScale = scale*subDescr[i].scale` and
 * `childOffset = offset + scale*subDescr[i].shift` (composing `S_i` after `T`, i.e. `T_child =
 * T_parent . S_i`) - note this is `offset + scale*shift`, not `T_parent(shift)`: that's exactly what
 * lets each slot's `scale`/`shift` be picked completely independently, with no relationship required
 * between them. (The older, less general version of this shared construction, before `scale`/`shift`
 * were split out into `SubDescr`, used a single `S_i(x) = r*x + c*corners[i]` for every slot, which
 * only composes this same simple way when `r + c = 1` for every slot - see git history for that
 * derivation. `scale`/`shift` sidestep needing any such shared constraint at all.)
 *
 * `descr.glueMap` is computed once by the caller (per shape, cached in the `descr` itself) and
 * threaded through unchanged rather than recomputed on every recursive call - see FractalDescr's own
 * doc comment for exactly what it means. `labels` (returned alongside `pos`/`adj` below) is built
 * directly at the `n = 1` base case (leaf vertex `v` -> address `"v"`) and, at `n > 1`, by prepending
 * each sub-copy's own slot index to ITS OWN `labels` (`subs[s]`'s address `a` becomes this call's own
 * address `${s},${a}`) before combining via mergeBoards() - see that function's own doc comment for
 * how `labels` (like `pos`/`adj`) gets carried through the same merge/remap.
 *
 * The structural merge itself is built as one `merges` list across every `glueMap` entry and resolved
 * by a single mergeBoards() call (see that function's own doc comment for why this - rather than
 * folding subs in one at a time - is what makes octahedronFractalDescr()'s own transitive antipodal-
 * corner coincidence come out correct): for entry `(P, Q) -> {object, selfVertices, otherVertices}`,
 * `glueObjectAddresses(object, selfVertices, n - 1)` and `glueObjectAddresses(object, otherVertices,
 * n - 1)` give two address lists of equal length, already in mutually-corresponding order (see `GlueEntry`'s own doc
 * comment) - looking each one up in `subs[P].labels`/`subs[Q].labels` (already-built order-`(n-1)`
 * instances) and zipping position-by-position gives every merge pair this entry contributes, in one
 * step - a single mechanism covering what used to be a `nodeGlueMap`/`edgeGlueMap` split with
 * separate chain-reversal logic for each.
 */
function nodeEdgeMergeFlakeRec(
    n: number, scale: number, offset: number[], descr: FractalDescr,
): SubFlakeResult {
    const { leafPos, leafConn, subDescr, glueMap } = descr;
    if (n === 1) {
        const pos = leafPos.map(p => p.map((v, d) => scale * v + offset[d]));
        const adj = zeroAdj(leafPos.length);
        for (const [a, b] of leafConn) { adj[a][b] = 1; adj[b][a] = 1; }
        const labels = new Map(leafPos.map((_, v): [string, number] => [String(v), v]));
        return { pos, adj, labels };
    }

    const subs = subDescr.map(sd =>
        nodeEdgeMergeFlakeRec(n - 1, scale * sd.scale, offset.map((o, d) => o + scale * sd.shift[d]), descr));

    const merges: [[number, number], [number, number]][] = [];
    for (const [key, entry] of glueMap) {
        const [P, Q] = key.split(',').map(Number);
        const selfAddrs = glueObjectAddresses(entry.object, entry.selfVertices, n - 1);
        const otherAddrs = glueObjectAddresses(entry.object, entry.otherVertices, n - 1);
        for (let i = 0; i < selfAddrs.length; i++)
            merges.push([[P, subs[P].labels.get(selfAddrs[i])!], [Q, subs[Q].labels.get(otherAddrs[i])!]]);
    }

    // Each sub's own addresses are relative to ITS OWN numbering - prepend its slot index so they
    // become valid addresses at THIS level, before combining (see this function's own doc comment).
    const boardsForMerge = subs.map((s, slot) => ({
        pos: s.pos, adj: s.adj,
        labels: new Map([...s.labels].map(([addr, idx]): [string, number] => [`${slot},${addr}`, idx])),
    }));
    const combined = mergeBoards(boardsForMerge, merges);

    return { pos: combined.pos, adj: combined.adj, labels: combined.labels };
}

/** Builds a "flake" fractal board of recursion order `n` from its static `descr` - see FractalDescr's own doc comment. */
export function buildFractal(n: number, descr: FractalDescr): { pos: number[][]; adj: Uint8Array[] } {
    const offset = new Array(descr.leafPos[0].length).fill(0);
    const built = nodeEdgeMergeFlakeRec(n, descr.globalScale ** (n - 1), offset, descr);
    return { pos: built.pos, adj: built.adj };
}
