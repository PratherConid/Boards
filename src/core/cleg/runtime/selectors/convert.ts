import type { Selector } from '../types.js';
import { spendSteps } from '../limits.js';

export type ConvCmpOp = 'convlt' | 'conveq' | 'convgt' | 'convclt' | 'convceq' | 'convcgt';

export type Conversion = Extract<Selector, { op: 'conva' | 'conve' | ConvCmpOp }>;

// Universal selection requires zero unselected neighbors. Existential selection requires at least one selected neighbor.
function convCmpParams(sel: Conversion):
    { cmp: 'lt' | 'eq' | 'gt'; complement: boolean; n: number } {
    switch (sel.op) {
        case 'conva': return { cmp: 'eq', complement: true, n: 0 };
        case 'conve': return { cmp: 'gt', complement: false, n: 0 };
        case 'convlt': return { cmp: 'lt', complement: false, n: sel.n };
        case 'conveq': return { cmp: 'eq', complement: false, n: sel.n };
        case 'convgt': return { cmp: 'gt', complement: false, n: sel.n };
        case 'convclt': return { cmp: 'lt', complement: true, n: sel.n };
        case 'convceq': return { cmp: 'eq', complement: true, n: sel.n };
        case 'convcgt': return { cmp: 'gt', complement: true, n: sel.n };
    }
}

// Two shapes are associated when one vertex set contains the other.
function isAssociated(a: number[], b: number[]): boolean {
    const [small, large] = a.length <= b.length ? [a, b] : [b, a];
    const largeSet = new Set(large);
    return small.every(x => largeSet.has(x));
}

/** Keep targets whose associated source objects satisfy the selector's count test. */
export function convertObjects<F, T>(
    sel: Conversion, allTo: T[], toMembers: (to: T) => number[],
    allFrom: F[], fromMembers: (from: F) => number[], fromKey: (from: F) => string | number,
    selectedFromKeys: ReadonlySet<string | number>,
): T[] {
    const { cmp, complement, n } = convCmpParams(sel);
    spendSteps(allTo.length * allFrom.length);
    return allTo.filter(to => {
        const toM = toMembers(to);
        const associated = allFrom.filter(from => isAssociated(toM, fromMembers(from)));
        const selectedCount = associated.filter(from => selectedFromKeys.has(fromKey(from))).length;
        const count = complement ? associated.length - selectedCount : selectedCount;
        return cmp === 'lt' ? count < n : cmp === 'eq' ? count === n : count > n;
    });
}
