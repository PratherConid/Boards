import type { BoardEdge, BoardSimplex, BoardQuad } from './types.js';

// cleg's one source of randomness: a seeded mulberry32 generator. Each cleg program run owns one
// (clegEval.ts's GlobalInfo.random) and hands it to every select*()/randomlyRemove()/
// randomlyTake()/board modifier it calls, so a given seed always reproduces the same board.
// Integer-only arithmetic (Math.imul, >>> 0) so ai/include/game/selector.h's port draws the exact
// same sequence.
export class ClegRandom {
    private state: number | null;

    constructor(seed: number | null) {
        this.state = seed === null ? null : seed | 0;
    }

    // The next draw, uniform in [0, 1) - a 32-bit integer divided by 2^32, so `next() * k` (k a
    // small integer) is exact in a double and floors identically in C++.
    next(): number {
        if (this.state === null) throw new Error("This Goes game needs its original boardSeed to reproduce its Cleg board.");
        this.state = (this.state + 0x6D2B79F5) | 0;
        let t = Math.imul(this.state ^ (this.state >>> 15), this.state | 1);
        t = (t + Math.imul(t ^ (t >>> 7), t | 61)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }
}

// Lexicographic order over node-index lists (a shorter prefix sorts first) - the canonical order
// randomlyRemove/randomlyTake put node/edge/simp/quad items in before shuffling (see below), each
// object kind compared by its own already-canonical node fields. Exported for builtins/collections.ts's
// set-element order.
export function compareIndexLists(a: readonly number[], b: readonly number[]): number {
    for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i];
    return a.length - b.length;
}
export const compareNodes = (a: number, b: number) => a - b;
export const compareEdges = (a: BoardEdge, b: BoardEdge) => compareIndexLists([a.n1, a.n2], [b.n1, b.n2]);
export const compareSimps = (a: BoardSimplex, b: BoardSimplex) => compareIndexLists(a.nodes, b.nodes);
export const compareQuads = (a: BoardQuad, b: BoardQuad) =>
    compareIndexLists([a.n1, a.n2, a.n3, a.n4], [b.n1, b.n2, b.n3, b.n4]);

// Returns a NEW array with exactly `removeCount` (clamped to [0, items.length], since removing more
// than exist isn't meaningful) pseudo-randomly-chosen elements dropped, via a partial Fisher-Yates
// shuffle (only the first `removeCount` positions need to be randomized to pick which elements to
// drop) over `random`. `items` is first sorted by `compare`, so which elements get dropped
// depends only on the seed and the item SET, not on the order an earlier operation happened to
// produce them in (that order differs between this file and its C++ port). The rest of this file's
// set operations are pure and order-preserving; rrmn/rrmp (the only Selector ops that use this) and
// rpkn/rpkp (which use randomlyTake just below instead) don't preserve the kept elements' relative
// order. Exported for builtins/collections.ts's own `randRmN` builtin, which performs this exact
// operation on a cleg set.
export function randomlyRemove<T>(
    items: T[], removeCount: number, compare: (a: T, b: T) => number, random: ClegRandom,
): T[] {
    const n = items.length;
    const toRemove = Math.min(Math.max(removeCount, 0), n);
    const shuffled = [...items].sort(compare);
    for (let i = 0; i < toRemove; i++) {
        const j = i + Math.floor(random.next() * (n - i));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    return shuffled.slice(toRemove);
}

// The take-instead-of-remove counterpart of randomlyRemove just above - same sort and partial
// Fisher-Yates shuffle (the first `takeCount` positions become the randomized ones), but returns
// THOSE positions (the taken elements) rather than the rest. Exported for builtins/collections.ts's own
// `randTakeN` builtin, which performs this exact operation on a cleg set.
export function randomlyTake<T>(
    items: T[], takeCount: number, compare: (a: T, b: T) => number, random: ClegRandom,
): T[] {
    const n = items.length;
    const toTake = Math.min(Math.max(takeCount, 0), n);
    const shuffled = [...items].sort(compare);
    for (let i = 0; i < toTake; i++) {
        const j = i + Math.floor(random.next() * (n - i));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    return shuffled.slice(0, toTake);
}
