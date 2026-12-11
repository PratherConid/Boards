import { type BoardConfig, type Selector, Embedding } from '../types.js';
import { ClegRandom } from '../random.js';
import { selectNode, selectEdge } from '../selectors/evaluate.js';
import { nodeInducedSubgraph, edgeInducedSubgraph, nodeEdgeInducedSubgraph, product } from './transforms.js';
import { zeroAdj } from '../topology.js';
import { make } from './config.js';
import type { ProdSelector } from '../clegBase.js';

// Fixed once per multiProd call, from `boards`' own ORIGINAL (unrestricted) sizes: `Ns[k]` is
// boards[k]'s own node count, and `stride[k]` lets any tuple of per-board node indices flatten
// to/from one "original" flat index into the full (never fully materialized)
// Ns[0] x Ns[1] x ... x Ns[N-1] product space - the one shared universe every ProdSelector
// combinator (psUnion/psInter/psDiff) has to combine its own operands against. This has to be fixed
// UP FRONT, before any psBase/psUnion/psInter/psDiff runs: two differently-restricted intermediate
// boards (e.g. one psBase restricting board 0, another restricting board 1) would otherwise have no
// common index space to combine against at all.
interface FullProductIndex { Ns: number[]; stride: number[]; total: number; }

export function makeFullProductIndex(boards: BoardConfig[]): FullProductIndex {
    const Ns = boards.map(b => b.N);
    const stride = new Array<number>(Ns.length);
    stride[Ns.length - 1] = 1;
    for (let k = Ns.length - 2; k >= 0; k--) stride[k] = stride[k + 1] * Ns[k + 1];
    const total = Ns.reduce((p, n) => p * n, 1);
    return { Ns, stride, total };
}

function fullIndexOf(fpi: FullProductIndex, tuple: number[]): number {
    return tuple.reduce((sum, n, k) => sum + n * fpi.stride[k], 0);
}

function tupleOfFullIndex(fpi: FullProductIndex, idx: number): number[] {
    return fpi.Ns.map((n, k) => Math.floor(idx / fpi.stride[k]) % n);
}

// Restricts `board` (always boards[psel.number], see evalProdSelector's own 'base' case) to just
// the nodes `sel` keeps - nodeInducedSubgraph directly for a node selector, or (mirroring
// edgeInducedSubgraph's own "which nodes survive" rule) the nodes touched by at least one selected
// edge for an edge selector. Returns the restricted board AND which of `board`'s own ORIGINAL node
// indices survived, in the same ascending order nodeInducedSubgraph/edgeInducedSubgraph themselves
// compact to - evalProdSelector's own full-product index bookkeeping needs that mapping to place
// the restricted board's own local nodes back into the fixed full index space (FullProductIndex).
// Throws for any SelectorType other than node/edge - unlike psBase itself (which accepts any
// SelectorType at the data-structure level - see ProdSelector's own doc comment), multiProd's own
// evaluation requires node or edge specifically, since there's no other sensible way to turn a
// tri/quad selection into "which nodes of this one factor board survive".
function restrictBoardBySelector(
    board: BoardConfig, sel: Selector, random: ClegRandom,
): { bc: BoardConfig; survivors: number[] } {
    if (sel.type === 'node') {
        const kept = selectNode(board.adj, board.emb.pos, sel, random);
        return { bc: nodeInducedSubgraph(board, kept), survivors: [...kept].sort((a, b) => a - b) };
    }
    if (sel.type === 'edge') {
        const edges = selectEdge(board.adj, board.emb.pos, sel, random);
        const kept = new Set(edges.flatMap(e => [e.n1, e.n2]));
        return { bc: edgeInducedSubgraph(board, edges), survivors: [...kept].sort((a, b) => a - b) };
    }
    throw new Error(
        `cleg: multiProd: psBase's own selector must be a node or edge selector, got a '${sel.type}' selector`);
}

// psBaseNE's own restriction (evalProdSelector's own 'baseNE' case) - unlike restrictBoardBySelector
// above (one selector, kind decides the whole strategy), `nodeSel`/`edgeSel` are already fixed to
// node/edge respectively (checked by psBaseNE's own resolveSelectorArg calls, not here), so there's
// no kind dispatch: the restricted board is always edgeSel's own edge-induced subgraph, plus
// whichever extra nodes nodeSel selects (see nodeEdgeInducedSubgraph) - a node nodeSel selects
// survives even with no kept incident edge, unlike a bare edge selector's own restriction.
function restrictBoardByNodeAndEdgeSelector(
    board: BoardConfig, nodeSel: Selector, edgeSel: Selector, random: ClegRandom,
): { bc: BoardConfig; survivors: number[] } {
    const extraNodes = selectNode(board.adj, board.emb.pos, nodeSel, random);
    const edges = selectEdge(board.adj, board.emb.pos, edgeSel, random);
    const kept = new Set(extraNodes);
    for (const e of edges) { kept.add(e.n1); kept.add(e.n2); }
    return { bc: nodeEdgeInducedSubgraph(board, extraNodes, edges), survivors: [...kept].sort((a, b) => a - b) };
}

// Every original flat index, 0..fpi.total-1 - the universal set 'all' and 'inter' (with zero
// operands) both denote (see ProdSelector's own doc comment on why those two coincide).
// Canonical (order-independent) string key for an edge between two ORIGINAL flat indices - the
// representation every combinator below actually tracks edges in (a Set<string>, alongside each
// node set's own Set<number>), so an edge a selector deliberately DROPS (psBaseNE's own `edgeSel`,
// or an edge-typed psBase whose selector excludes an edge between two otherwise-surviving nodes)
// stays dropped through psUnion/psInter/psDiff - unlike the old design (see this section's own git
// history), which tracked only node survival and re-derived every edge from `boards[k]`'s own
// ORIGINAL, unrestricted adjacency, silently reinstating any edge a selector had excluded the moment
// it was combined with another selector.
function edgeKey(a: number, b: number): string {
    return a < b ? `${a},${b}` : `${b},${a}`;
}

// The exact edge set a `{ bc, origIndex }` result denotes, in ORIGINAL-flat-index terms (`bc`'s own
// local adjacency, translated back via `origIndex` the same way its own node set already is) -
// how every combinator below reads an operand's own edges, instead of re-deriving them from
// `boards[k]`'s own unrestricted adjacency.
function originalEdgeKeysOf(bc: BoardConfig, origIndex: number[]): Set<string> {
    const keys = new Set<string>();
    for (let i = 0; i < bc.N; i++)
        for (let j = i + 1; j < bc.N; j++)
            if (bc.adj[i][j]) keys.add(edgeKey(origIndex[i], origIndex[j]));
    return keys;
}

// The full, entirely unrestricted N-ary product - 'all', and 'inter' with zero operands (the usual
// absorbing-element identity for an empty intersection fold, matching Selector's own `(inter)`),
// both denote this. Folding product() across every factor UNCHANGED already produces local indices
// identical to the full flat index space (see combineRestrictedFactor's own doc comment on why an
// unrestricted factor's own "survivors" is the identity map), so origIndex here is simply
// `[0, 1, ..., fpi.total - 1]` - no remapping needed at all.
function fullProductResult(boards: BoardConfig[], fpi: FullProductIndex): { bc: BoardConfig; origIndex: number[] } {
    const bc = boards.reduce((acc, b) => product(acc, b));
    const origIndex = Array.from({ length: fpi.total }, (_, i) => i);
    return { bc, origIndex };
}

// Builds a real BoardConfig directly from an explicit node set AND edge set (both in ORIGINAL
// flat-index terms) - unlike the old buildFromOriginalIndices (see this section's own git history),
// this never re-derives adjacency from `boards[k]`'s own unrestricted adjacency; `edgeKeys` is
// already the complete, authoritative edge list, computed by whichever combinator called this from
// its own operands' own `originalEdgeKeysOf`. Every edge's own two endpoints are guaranteed to
// already be in `keptOriginal` (each combinator below only ever adds an edge alongside both its
// endpoints - see 'union'/'inter'/'diff' below), so no defensive lookup-miss handling is needed here.
// Embedding positions are unaffected by any of this - always the per-board position at the surviving
// tuple's own per-board node index, same as ever.
function buildFromNodesAndEdges(
    boards: BoardConfig[], fpi: FullProductIndex, keptOriginal: Set<number>, edgeKeys: Set<string>,
): { bc: BoardConfig; origIndex: number[] } {
    const origIndex = [...keptOriginal].sort((a, b) => a - b);
    const tuples = origIndex.map(idx => tupleOfFullIndex(fpi, idx));
    const embDim = boards.reduce((s, b) => s + b.emb.embDim, 0);
    const pos = tuples.map(tuple => tuple.flatMap((n, k) => boards[k].emb.pos[n]));
    const K = origIndex.length;
    const localIndexOfOriginal = new Map<number, number>(origIndex.map((orig, i) => [orig, i]));
    const adj = zeroAdj(K);
    for (const key of edgeKeys) {
        const [aStr, bStr] = key.split(',');
        const a = localIndexOfOriginal.get(Number(aStr))!;
        const b = localIndexOfOriginal.get(Number(bStr))!;
        adj[a][b] = 1;
        adj[b][a] = 1;
    }
    return { bc: make(new Embedding(embDim, pos), adj), origIndex };
}

/**
 * Evaluates a ProdSelector against `boards`/`fpi` into a real BoardConfig plus origIndex - every
 * combinator ultimately reduces to a pair of set operations, one over NODES (origIndex, "which of
 * the full product's original flat indices survive" - see FullProductIndex's own doc comment on why
 * that has to be fixed up front, from `boards`' own unrestricted sizes, rather than derived along
 * the way) and one over EDGES (edgeKey pairs, kept ENTIRELY separate from node survival - this is
 * what lets a selector that deliberately excludes an edge between two otherwise-surviving nodes
 * (psBaseNE's own `edgeSel`, or an edge-typed psBase) stay excluded once combined with another
 * selector, rather than being silently reinstated from `boards[k]`'s own unrestricted adjacency).
 *
 * 'all' is the full, unrestricted product (fullProductResult) - trivially both node- and
 * edge-complete, no restriction to speak of.
 *
 * 'base'/'baseNE' both restrict boards[number] (see restrictBoardBySelector/
 * restrictBoardByNodeAndEdgeSelector - the only difference between the two cases) and then, via the
 * shared combineRestrictedFactor, fold the real product() pairwise, left to right, across every
 * factor (boards[number] replaced by its restriction) - mathematically identical adjacency/embedding
 * to a direct N-ary construction, since product()'s own row-major node indexing composes correctly
 * under folding (`product(product(A,B),C)`'s own index `(a*NB+b)*NC+c` already equals the direct
 * 3-ary flattening `a*NB*NC+b*NC+c`). The resulting local node indices (and, since this is a real
 * product() fold rather than a re-derivation, the resulting EDGES too, already correctly reflecting
 * whichever edges the restriction dropped) are then translated back into the fixed full-product
 * index space one at a time (decompose via the RESTRICTED factors' own sizes, substitute the
 * restricted coordinate's own local index for its ORIGINAL boards[number] index via `survivors`,
 * then flatten via `fpi`).
 *
 * 'union'/'inter'/'diff' recursively evaluate their own operands first, read each operand's own
 * node AND edge sets (origIndex, originalEdgeKeysOf(bc, origIndex)) - NOT `boards[k]`'s own
 * unrestricted adjacency - and combine both via the SAME ordinary Set operation the combinator's own
 * name implies: 'union' unions both; 'inter' intersects both (an edge survives only if literally
 * every operand's own edge set contains it, which - since an edge's presence in an operand already
 * implies both its endpoints are in that SAME operand's own node set - automatically guarantees both
 * endpoints survive the node intersection too, no extra filtering needed); 'diff' subtracts `b`'s
 * own NODES from `a`'s (exactly as before - `b` only ever determines node removal, never touches
 * `a`'s own edge exclusions directly), then keeps exactly `a`'s own edges whose both endpoints
 * survived that node removal. Every combined result is finally materialized via
 * buildFromNodesAndEdges - a fresh BoardConfig for exactly the combined node AND edge sets, no
 * re-derivation from the original per-factor boards anywhere in this path.
 */
// Shared by evalProdSelector's own 'base'/'baseNE' cases - see evalProdSelector's own doc comment
// for the full algorithm this implements (folding product() across every factor, `number`'s own
// replaced by `restricted`, then translating the fold's local node indices back into the fixed
// full-product index space via `survivors`/`fpi`). The two cases differ only in how `restricted`/
// `survivors` themselves get computed (restrictBoardBySelector vs.
// restrictBoardByNodeAndEdgeSelector) - everything downstream of that is identical, hence this one
// shared helper rather than two near-duplicate case bodies.
function combineRestrictedFactor(
    boards: BoardConfig[], fpi: FullProductIndex, number: number, restricted: BoardConfig, survivors: number[],
): { bc: BoardConfig; origIndex: number[] } {
    const factorBoards = boards.map((b, i) => i === number ? restricted : b);
    const bc = factorBoards.reduce((acc, b) => product(acc, b));
    const localNs = factorBoards.map(b => b.N);
    const localStride = new Array<number>(localNs.length);
    localStride[localNs.length - 1] = 1;
    for (let k = localNs.length - 2; k >= 0; k--) localStride[k] = localStride[k + 1] * localNs[k + 1];
    const origIndex = new Array<number>(bc.N);
    for (let local = 0; local < bc.N; local++) {
        const tuple = localNs.map((n, k) => Math.floor(local / localStride[k]) % n);
        tuple[number] = survivors[tuple[number]];
        origIndex[local] = fullIndexOf(fpi, tuple);
    }
    return { bc, origIndex };
}

export function evalProdSelector(
    boards: BoardConfig[], fpi: FullProductIndex, psel: ProdSelector, random: ClegRandom,
): { bc: BoardConfig; origIndex: number[] } {
    switch (psel.op) {
        case 'all':
            return fullProductResult(boards, fpi);
        case 'base': {
            const { bc: restricted, survivors } = restrictBoardBySelector(boards[psel.number], psel.sel, random);
            return combineRestrictedFactor(boards, fpi, psel.number, restricted, survivors);
        }
        case 'baseNE': {
            const { bc: restricted, survivors } =
                restrictBoardByNodeAndEdgeSelector(boards[psel.number], psel.nodeSel, psel.edgeSel, random);
            return combineRestrictedFactor(boards, fpi, psel.number, restricted, survivors);
        }
        case 'union': {
            const nodes = new Set<number>();
            const edges = new Set<string>();
            for (const item of psel.items) {
                const r = evalProdSelector(boards, fpi, item, random);
                for (const idx of r.origIndex) nodes.add(idx);
                for (const key of originalEdgeKeysOf(r.bc, r.origIndex)) edges.add(key);
            }
            return buildFromNodesAndEdges(boards, fpi, nodes, edges);
        }
        case 'inter': {
            if (psel.items.length === 0) return fullProductResult(boards, fpi);
            const results = psel.items.map(item => evalProdSelector(boards, fpi, item, random));
            let nodes = new Set(results[0].origIndex);
            let edges = originalEdgeKeysOf(results[0].bc, results[0].origIndex);
            for (let i = 1; i < results.length; i++) {
                const nextNodes = new Set(results[i].origIndex);
                nodes = new Set([...nodes].filter(idx => nextNodes.has(idx)));
                const nextEdges = originalEdgeKeysOf(results[i].bc, results[i].origIndex);
                edges = new Set([...edges].filter(key => nextEdges.has(key)));
            }
            return buildFromNodesAndEdges(boards, fpi, nodes, edges);
        }
        case 'diff': {
            const ra = evalProdSelector(boards, fpi, psel.a, random);
            const rb = evalProdSelector(boards, fpi, psel.b, random);
            const bNodes = new Set(rb.origIndex);
            const nodes = new Set([...ra.origIndex].filter(idx => !bNodes.has(idx)));
            const aEdges = originalEdgeKeysOf(ra.bc, ra.origIndex);
            const edges = new Set([...aEdges].filter(key => {
                const [aStr, bStr] = key.split(',');
                return nodes.has(Number(aStr)) && nodes.has(Number(bStr));
            }));
            return buildFromNodesAndEdges(boards, fpi, nodes, edges);
        }
    }
}
