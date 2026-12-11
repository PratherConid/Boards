import {
    type BoardEdge, type BoardSimplex, type BoardQuad, type Selector, makeBoardEdge, simpN, simpType,
} from '../types.js';
import {
    ClegRandom, randomlyRemove, randomlyTake, compareNodes, compareEdges, compareSimps, compareQuads,
} from '../random.js';
import { describeSelectorType, isSimpType } from './parse.js';
import { convertObjects, type Conversion } from './convert.js';
import { findSimplices, findQuads } from '../topology.js';

function degree(adj: Uint8Array[], i: number): number {
    return adj[i].reduce((s, v) => s + (v ? 1 : 0), 0);
}

// Generic Map-based dedupe, keyed by `key(item)` - the last item seen for a given key overwrites the
// value, but the FIRST occurrence's position in iteration order is kept (a Map.set on an existing
// key doesn't move it), matching Set/Map union semantics throughout this file. Shared by every
// object kind's own `union` case below.
function dedupeByKey<T>(items: T[], key: (item: T) => string | number): T[] {
    const byKey = new Map<string | number, T>();
    for (const item of items) byKey.set(key(item), item);
    return [...byKey.values()];
}

// BoardEdge/BoardSimplex/BoardQuad aren't valid Set/Map keys themselves (two structurally-equal
// values are different objects), so union/inter/diff/compl below key them by these canonical string
// ids whenever they need set-like membership tests - each type's own canonical-construction
// invariant (BoardEdge: n1 <= n2; BoardSimplex: nodes ascending; BoardQuad: the
// lexicographically-least of its own cycle's 8 rotation/reflection relabelings - see makeBoardQuad,
// types.ts) already makes this unique per object, regardless of which vertex/direction it
// was found from.
function edgeKey(e: BoardEdge): string {
    return `${e.n1},${e.n2}`;
}

function simpKey(t: BoardSimplex): string {
    return t.nodes.join(',');
}

function quadKey(s: BoardQuad): string {
    return `${s.n1},${s.n2},${s.n3},${s.n4}`;
}

// Evaluate the source selector once for each conversion, using the same seeded stream as the caller.
function convert<T>(
    adj: Uint8Array[], pos: number[][], sel: Conversion, random: ClegRandom,
    targets: T[], members: (target: T) => number[], key: (target: T) => string | number,
): T[] {
    const sameKind = (keys: ReadonlySet<string | number>) =>
        convertObjects(sel, targets, members, targets, members, key, keys);
    if (sel.from === 'node') {
        const keys = selectNode(adj, pos, sel.a, random);
        if (sel.type === 'node') return sameKind(keys);
        const nodes = Array.from({ length: adj.length }, (_, i) => i);
        return convertObjects(sel, targets, members, nodes, i => [i], i => i, keys);
    }
    if (sel.from === 'edge') {
        const keys = new Set(selectEdge(adj, pos, sel.a, random).map(edgeKey));
        if (sel.type === 'edge') return sameKind(keys);
        const edges = selectEdge(adj, pos, { op: 'all', type: 'edge' }, random);
        return convertObjects(sel, targets, members, edges, e => [e.n1, e.n2], edgeKey, keys);
    }
    if (isSimpType(sel.from)) {
        const simplices = selectSimp(adj, pos, { op: 'all', type: sel.from }, random);
        const keys = new Set(selectSimp(adj, pos, sel.a, random).map(simpKey));
        return convertObjects(sel, targets, members, simplices, t => t.nodes, simpKey, keys);
    }
    const keys = new Set(selectQuad(adj, pos, sel.a, random).map(quadKey));
    if (sel.type === 'quad') return sameKind(keys);
    const quads = selectQuad(adj, pos, { op: 'all', type: 'quad' }, random);
    return convertObjects(sel, targets, members, quads, q => [q.n1, q.n2, q.n3, q.n4], quadKey, keys);
}

// Applies whichever of rrmn/rrmp/rpkn/rpkp `sel` itself is to an already-evaluated `base` array -
// shared by every object kind's own switch below, which are otherwise identical for these 4 ops
// modulo which selectNode/selectEdge/selectSimp/selectQuad call produced `base` (and selectNode's
// own extra Set wrapping around the result).
function applyRandomOp<T>(
    sel: Extract<Selector, { op: 'rrmn' | 'rrmp' | 'rpkn' | 'rpkp' }>, base: T[], compare: (a: T, b: T) => number,
    random: ClegRandom,
): T[] {
    switch (sel.op) {
        case 'rrmn': return randomlyRemove(base, sel.count, compare, random);
        case 'rrmp': return randomlyRemove(base, Math.floor(sel.frac * base.length), compare, random);
        case 'rpkn': return randomlyTake(base, sel.count, compare, random);
        case 'rpkp': return randomlyTake(base, Math.floor(sel.frac * base.length), compare, random);
    }
}

/**
 * Evaluates a node Selector against a board's adjacency matrix, returning the set of selected node
 * indices. Mutually recursive with selectEdge()/selectSimp()/selectQuad() via the conva/conve
 * operators. `pos` isn't used by any selector in the current grammar, but is threaded through
 * (matching the other three evaluators' own signatures) for future position-based selectors.
 */
export function selectNode(adj: Uint8Array[], pos: number[][], sel: Selector, random: ClegRandom): Set<number> {
    if (sel.type !== 'node')
        throw new Error(`selectNode: expected a node selector, got ${describeSelectorType(sel.type)} selector (op '${sel.op}')`);
    const N = adj.length;
    switch (sel.op) {
        case 'union': {
            const out = new Set<number>();
            for (const item of sel.items) for (const x of selectNode(adj, pos, item, random)) out.add(x);
            return out;
        }
        case 'inter': {
            // Zero operands is the universal set, matching (all) - see Selector's own doc comment
            // (types.ts) on why an empty inter is the identity for intersection's fold.
            if (sel.items.length === 0) return selectNode(adj, pos, { op: 'all', type: 'node' }, random);
            let acc = selectNode(adj, pos, sel.items[0], random);
            for (let i = 1; i < sel.items.length; i++) {
                const next = selectNode(adj, pos, sel.items[i], random);
                acc = new Set([...acc].filter(x => next.has(x)));
            }
            return acc;
        }
        case 'diff': {
            const a = selectNode(adj, pos, sel.a, random), b = selectNode(adj, pos, sel.b, random);
            return new Set([...a].filter(x => !b.has(x)));
        }
        case 'compl': {
            const a = selectNode(adj, pos, sel.a, random);
            const out = new Set<number>();
            for (let i = 0; i < N; i++) if (!a.has(i)) out.add(i);
            return out;
        }
        case 'more': {
            const a = selectNode(adj, pos, sel.a, random);
            const out = new Set(a);
            // Repeats the one-step expansion `steps` times (default 1) - each step only walks
            // `frontier` (the nodes newly added by the PREVIOUS step, not the whole accumulated `out`
            // again), since a node's own neighbors were already fully explored the one time it itself
            // became part of the frontier.
            let frontier = [...a];
            const steps = sel.steps ?? 1;
            for (let s = 0; s < steps && frontier.length > 0; s++) {
                const nextFrontier: number[] = [];
                for (const i of frontier)
                    for (let j = 0; j < N; j++)
                        if (adj[i][j] && !out.has(j)) { out.add(j); nextFrontier.push(j); }
                frontier = nextFrontier;
            }
            return out;
        }
        case 'all': {
            const out = new Set<number>();
            for (let i = 0; i < N; i++) out.add(i);
            return out;
        }
        case 'none':
            return new Set();
        case 'deg': {
            const out = new Set<number>();
            for (let i = 0; i < N; i++) {
                const d = degree(adj, i);
                if ((sel.cmp === 'eq' && d === sel.n) || (sel.cmp === 'gt' && d > sel.n) || (sel.cmp === 'lt' && d < sel.n))
                    out.add(i);
            }
            return out;
        }
        case 'conva': case 'conve':
        case 'convlt': case 'conveq': case 'convgt': case 'convclt': case 'convceq': case 'convcgt': {
            const nodes = Array.from({ length: N }, (_, i) => i);
            return new Set(convert(adj, pos, sel, random, nodes, i => [i], i => i));
        }
        case 'rrmn': case 'rrmp': case 'rpkn': case 'rpkp':
            return new Set(applyRandomOp(sel, [...selectNode(adj, pos, sel.a, random)], compareNodes, random));
        case 'raw':
            // sel.type !== 'node' was already rejected above, but that doesn't by itself guarantee
            // sel.items (a separately-tagged SelectedVals) agrees - a hand-built Selector could still
            // have the two fields out of sync, so this is checked for real, not just asserted.
            if (sel.items.kind !== 'node')
                throw new Error(`selectNode: 'raw' selector's own items must be node-kind, got '${sel.items.kind}'`);
            return new Set(sel.items.value);
        default:
            throw new Error(`selectNode: unexpected node-selector op '${(sel as Selector).op}'`);
    }
}

/**
 * Evaluates an edge Selector against a board's adjacency matrix, returning the list of selected
 * edges as BoardEdge values (deduplicated). Mutually recursive with selectNode()/selectSimp()/
 * selectQuad() via the conva/conve operators.
 */
export function selectEdge(adj: Uint8Array[], pos: number[][], sel: Selector, random: ClegRandom): BoardEdge[] {
    if (sel.type !== 'edge')
        throw new Error(`selectEdge: expected an edge selector, got ${describeSelectorType(sel.type)} selector (op '${sel.op}')`);
    const N = adj.length;
    switch (sel.op) {
        case 'union':
            return dedupeByKey(sel.items.flatMap(item => selectEdge(adj, pos, item, random)), edgeKey);
        case 'inter': {
            if (sel.items.length === 0) return selectEdge(adj, pos, { op: 'all', type: 'edge' }, random);
            let acc = selectEdge(adj, pos, sel.items[0], random);
            for (let i = 1; i < sel.items.length; i++) {
                const nextKeys = new Set(selectEdge(adj, pos, sel.items[i], random).map(edgeKey));
                acc = acc.filter(e => nextKeys.has(edgeKey(e)));
            }
            return acc;
        }
        case 'diff': {
            const a = selectEdge(adj, pos, sel.a, random);
            const bKeys = new Set(selectEdge(adj, pos, sel.b, random).map(edgeKey));
            return a.filter(e => !bKeys.has(edgeKey(e)));
        }
        case 'compl': {
            const aKeys = new Set(selectEdge(adj, pos, sel.a, random).map(edgeKey));
            const out: BoardEdge[] = [];
            for (let i = 0; i < N; i++)
                for (let j = i + 1; j < N; j++) {
                    if (!adj[i][j]) continue;
                    const e = makeBoardEdge(i, j);
                    if (!aKeys.has(edgeKey(e))) out.push(e);
                }
            return out;
        }
        case 'more': {
            const a = selectEdge(adj, pos, sel.a, random);
            const outByKey = new Map<string | number, BoardEdge>(a.map(e => [edgeKey(e), e]));
            const touchedNodes = new Set<number>();
            for (const e of a) { touchedNodes.add(e.n1); touchedNodes.add(e.n2); }
            // Repeats the one-step expansion `steps` times (default 1). Mirrors the node case's own
            // frontier trick: `frontier` is only the nodes newly touched by the PREVIOUS step, since a
            // node's own incident edges are all added to `outByKey` the one time it itself becomes
            // part of the frontier - a later step never needs to re-scan an already-touched node.
            let frontier = [...touchedNodes];
            const steps = sel.steps ?? 1;
            for (let s = 0; s < steps && frontier.length > 0; s++) {
                const nextFrontier: number[] = [];
                for (const i of frontier)
                    for (let j = 0; j < N; j++) {
                        if (!adj[i][j]) continue;
                        outByKey.set(edgeKey(makeBoardEdge(i, j)), makeBoardEdge(i, j));
                        if (!touchedNodes.has(j)) { touchedNodes.add(j); nextFrontier.push(j); }
                    }
                frontier = nextFrontier;
            }
            return [...outByKey.values()];
        }
        case 'all': {
            const out: BoardEdge[] = [];
            for (let i = 0; i < N; i++)
                for (let j = i + 1; j < N; j++)
                    if (adj[i][j]) out.push(makeBoardEdge(i, j));
            return out;
        }
        case 'none':
            return [];
        case 'conva': case 'conve':
        case 'convlt': case 'conveq': case 'convgt': case 'convclt': case 'convceq': case 'convcgt': {
            const edges = selectEdge(adj, pos, { op: 'all', type: 'edge' }, random);
            return convert(adj, pos, sel, random, edges, e => [e.n1, e.n2], edgeKey);
        }
        case 'rrmn': case 'rrmp': case 'rpkn': case 'rpkp':
            return applyRandomOp(sel, selectEdge(adj, pos, sel.a, random), compareEdges, random);
        case 'raw':
            if (sel.items.kind !== 'edge')
                throw new Error(`selectEdge: 'raw' selector's own items must be edge-kind, got '${sel.items.kind}'`);
            return [...sel.items.value];
        default:
            throw new Error(`selectEdge: unexpected edge-selector op '${(sel as Selector).op}'`);
    }
}

/**
 * Evaluates a simp Selector (of any arity N - `sel.type` is some `simp N`) against a board's
 * adjacency matrix, returning the list of selected N-simplices as BoardSimplex values
 * (deduplicated) - the simplex counterpart of selectEdge/selectQuad above. `(all)` is every
 * N-simplex topology.ts's findSimplices() finds. Mutually recursive with selectNode()/
 * selectEdge()/selectQuad() (and itself, for a simp M <-> simp N conversion) via the conva/conve
 * operators.
 */
export function selectSimp(adj: Uint8Array[], pos: number[][], sel: Selector, random: ClegRandom): BoardSimplex[] {
    const n = simpN(sel.type);
    if (n === null)
        throw new Error(`selectSimp: expected a simp selector, got ${describeSelectorType(sel.type)} selector (op '${sel.op}')`);
    switch (sel.op) {
        case 'union':
            return dedupeByKey(sel.items.flatMap(item => selectSimp(adj, pos, item, random)), simpKey);
        case 'inter': {
            if (sel.items.length === 0) return selectSimp(adj, pos, { op: 'all', type: sel.type }, random);
            let acc = selectSimp(adj, pos, sel.items[0], random);
            for (let i = 1; i < sel.items.length; i++) {
                const nextKeys = new Set(selectSimp(adj, pos, sel.items[i], random).map(simpKey));
                acc = acc.filter(t => nextKeys.has(simpKey(t)));
            }
            return acc;
        }
        case 'diff': {
            const a = selectSimp(adj, pos, sel.a, random);
            const bKeys = new Set(selectSimp(adj, pos, sel.b, random).map(simpKey));
            return a.filter(t => !bKeys.has(simpKey(t)));
        }
        case 'compl': {
            const aKeys = new Set(selectSimp(adj, pos, sel.a, random).map(simpKey));
            return findSimplices(adj, n).filter(t => !aKeys.has(simpKey(t)));
        }
        case 'all':
            return findSimplices(adj, n);
        case 'none':
            return [];
        case 'conva': case 'conve':
        case 'convlt': case 'conveq': case 'convgt': case 'convclt': case 'convceq': case 'convcgt': {
            if (sel.from === 'quad')
                throw new Error(`selectSimp: no association is defined between 'simp' and 'quad'`);
            const simplices = selectSimp(adj, pos, { op: 'all', type: sel.type }, random);
            return convert(adj, pos, sel, random, simplices, t => t.nodes, simpKey);
        }
        case 'rrmn': case 'rrmp': case 'rpkn': case 'rpkp':
            return applyRandomOp(sel, selectSimp(adj, pos, sel.a, random), compareSimps, random);
        case 'raw':
            if (sel.items.kind !== 'simp')
                throw new Error(`selectSimp: 'raw' selector's own items must be simp-kind, got '${sel.items.kind}'`);
            return [...sel.items.value];
        default:
            throw new Error(`selectSimp: unexpected simp-selector op '${(sel as Selector).op}'`);
    }
}

/** Evaluates `sel` as a triangle (simp 2) selector - selectSimp()'s own N=2 special
 * case, kept as a thin sugar wrapper (see this file's own top comment) for callers that only ever
 * deal in triangles (boards/forms.ts's triangleForm/triCentralize). Throws if `sel` isn't
 * specifically simp 2 (not just any simp N). */
export function selectTriangle(adj: Uint8Array[], pos: number[][], sel: Selector, random: ClegRandom): BoardSimplex[] {
    if (sel.type !== simpType(2))
        throw new Error(`selectTriangle: expected a triangle selector, got ${describeSelectorType(sel.type)} selector (op '${sel.op}')`);
    return selectSimp(adj, pos, sel, random);
}

/**
 * Evaluates a quad Selector against a board's adjacency matrix, returning the list of selected
 * quads as BoardQuad values (deduplicated) - the quad counterpart of selectSimp above.
 * `(all)` is every quad topology.ts's findQuads() finds. Mutually recursive with
 * selectNode()/selectEdge() via the conva/conve operators.
 */
export function selectQuad(adj: Uint8Array[], pos: number[][], sel: Selector, random: ClegRandom): BoardQuad[] {
    if (sel.type !== 'quad')
        throw new Error(`selectQuad: expected a quad selector, got ${describeSelectorType(sel.type)} selector (op '${sel.op}')`);
    switch (sel.op) {
        case 'union':
            return dedupeByKey(sel.items.flatMap(item => selectQuad(adj, pos, item, random)), quadKey);
        case 'inter': {
            if (sel.items.length === 0) return selectQuad(adj, pos, { op: 'all', type: 'quad' }, random);
            let acc = selectQuad(adj, pos, sel.items[0], random);
            for (let i = 1; i < sel.items.length; i++) {
                const nextKeys = new Set(selectQuad(adj, pos, sel.items[i], random).map(quadKey));
                acc = acc.filter(s => nextKeys.has(quadKey(s)));
            }
            return acc;
        }
        case 'diff': {
            const a = selectQuad(adj, pos, sel.a, random);
            const bKeys = new Set(selectQuad(adj, pos, sel.b, random).map(quadKey));
            return a.filter(s => !bKeys.has(quadKey(s)));
        }
        case 'compl': {
            const aKeys = new Set(selectQuad(adj, pos, sel.a, random).map(quadKey));
            return findQuads(adj).filter(s => !aKeys.has(quadKey(s)));
        }
        case 'all':
            return findQuads(adj);
        case 'none':
            return [];
        case 'conva': case 'conve':
        case 'convlt': case 'conveq': case 'convgt': case 'convclt': case 'convceq': case 'convcgt': {
            if (isSimpType(sel.from))
                throw new Error(`selectQuad: no association is defined between 'simp' and 'quad'`);
            const quads = selectQuad(adj, pos, { op: 'all', type: 'quad' }, random);
            return convert(adj, pos, sel, random, quads, q => [q.n1, q.n2, q.n3, q.n4], quadKey);
        }
        case 'rrmn': case 'rrmp': case 'rpkn': case 'rpkp':
            return applyRandomOp(sel, selectQuad(adj, pos, sel.a, random), compareQuads, random);
        case 'raw':
            if (sel.items.kind !== 'quad')
                throw new Error(`selectQuad: 'raw' selector's own items must be quad-kind, got '${sel.items.kind}'`);
            return [...sel.items.value];
        default:
            throw new Error(`selectQuad: unexpected quad-selector op '${(sel as Selector).op}'`);
    }
}
