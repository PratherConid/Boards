import {
    type SelectorType, type SelectedVals, type BoardEdge, type BoardQuad, simpN, type BoardSimplex,
    type Selector, simpType,
} from '../types.js';
import { type ClegType, type ClegValue, typeToString, clegValueType } from '../clegBase.js';
import { parseSelector } from '../selectors/parse.js';

// The ClegType 'kind' a set of SelectorType `k` is made of - 'node' selections are plain numbers
// (node indices), 'edge'/'quad' match their own SelectorType name exactly, and any 'simp N'
// selection is made of 'simp'-kind elements (simp's own ClegType is erased - see its own doc
// comment - so this alone can't distinguish which N; resolveSelectorArg below checks that
// separately, against the actual VALUES, once it also knows the wanted N). Shared by
// resolveSelectorArg below (which needs to validate a `set`-typed selector argument against an
// already-known wantKind) and Selector's own 'raw' variant (types.ts), which this builds.
function selectorSetElemKind(k: SelectorType): ClegType['kind'] {
    if (k === 'node') return 'number';
    if (k === 'edge' || k === 'quad') return k;
    return 'simp';
}

// Unwraps a `set` ClegValue's own elements into the matching SelectedVals branch - `kind` must
// already be known to match the set's own elem type (checked by resolveSelectorArg's caller before
// this runs). 'node' collects into a real Set<number> (numbers have genuine equality); the other
// kinds stay plain arrays, matching SelectedVals' own doc comment on why.
function setValueToSelectedVals(kind: SelectorType, values: ClegValue[]): SelectedVals {
    if (kind === 'node') return { kind: 'node', value: new Set(values.map(v => (v as { value: number }).value)) };
    if (kind === 'edge') return { kind: 'edge', value: values.map(v => (v as { value: BoardEdge }).value) };
    if (kind === 'quad') return { kind: 'quad', value: values.map(v => (v as { value: BoardQuad }).value) };
    return { kind: 'simp', n: simpN(kind)!, value: values.map(v => (v as { value: BoardSimplex }).value) };
}

// Resolves a nis/eis/triangleForm/quadForm-style "selector-like" argument into a real Selector -
// a `sel` value (its actual kind checked against `wantKind` at runtime, since 'sel' carries no kind
// at the type level - see ClegType's own 'sel' doc comment), a `string` (parsed via `parseFn`,
// following selectors/parse.ts's own grammar exactly), or a `set` (of the ClegType matching
// `wantKind` - see selectorSetElemKind - wrapped directly into a `raw` Selector, no parsing
// involved). Shared by every builtin that accepts this shape, so the "string, sel, or set - kind-
// checked" logic exists in exactly one place.
export function resolveSelectorArg(
    callee: string, arg: ClegValue, wantKind: SelectorType, parseFn: (s: string) => Selector,
): Selector {
    if (arg.kind === 'string') return parseFn(arg.value);
    if (arg.kind === 'set') {
        if (arg.elem.kind !== selectorSetElemKind(wantKind))
            throw new Error(
                `cleg: '${callee}' expects a ${wantKind} selector, got a set of ${typeToString(arg.elem)}`);
        // simp's own ClegType is erased (no arity - see its own doc comment), so unlike edge/quad,
        // matching elem.kind alone doesn't guarantee every element is actually simp `wantN` - each
        // element's own real arity (BoardSimplex.nodes.length - 1) is checked directly instead.
        const wantN = simpN(wantKind);
        if (wantN !== null)
            for (const v of arg.value) {
                const actualN = (v as { value: BoardSimplex }).value.nodes.length - 1;
                if (actualN !== wantN)
                    throw new Error(
                        `cleg: '${callee}' expects a set of simp ${wantN} elements, got one of arity ${actualN}`);
            }
        return { op: 'raw', type: wantKind, items: setValueToSelectedVals(wantKind, arg.value) };
    }
    const sel = arg as { kind: 'sel'; selType: SelectorType; value: Selector };
    if (sel.selType !== wantKind)
        throw new Error(`cleg: '${callee}' expects a ${wantKind} selector, got a '${sel.selType}' selector`);
    return sel.value;
}

// Inverse of selectorSetElemKind above, for the three ClegType kinds it CAN determine purely from
// the type - used only by resolveAnyKindSelectorArg below, which (unlike resolveSelectorArg) has no
// fixed wantKind of its own to check a set's element type against, so it has to recover a
// SelectorType FROM the set's own element type instead. A 'simp'-kind element is handled separately
// there (see its own comment) - simp's own ClegType is erased (no arity - see its own doc comment),
// so unlike node/edge/quad, `kind === 'simp'` alone can't determine which SelectorType (simp2 vs
// simp3 vs ...) it corresponds to; only the set's own actual VALUES can.
function selectorTypeBySetElem(elem: ClegType): SelectorType | null {
    if (elem.kind === 'number') return 'node';
    if (elem.kind === 'edge' || elem.kind === 'quad') return elem.kind;
    return null;
}

// Resolves a selector argument whose own kind isn't fixed ahead of the call (mkSel/form/psBase) into
// a real Selector - a `sel` value (used directly, whatever SelectorType it is), a `string` (parsed via
// selectors/parse.ts's own context-free parseSelector, whichever kind the text itself turns out to be -
// unlike resolveSelectorArg's own string case, which parses against one fixed wantKind), or a `set`
// (of number/edge/simp/quad, wrapped into a `raw` Selector the same way resolveSelectorArg's own
// `set` case does). For a set of simp values specifically, the arity can't be read off the set's own
// (erased) elem type - it's read off the first VALUE's own actual arity instead, and every other
// value is checked to share it (a set genuinely mixing arities has no single SelectorType to report
// as, so it's rejected here rather than silently picking one).
export function resolveAnyKindSelectorArg(callee: string, arg: ClegValue): Selector {
    if (arg.kind === 'sel') return arg.value;
    if (arg.kind === 'string') return parseSelector((arg as { value: string }).value);
    if (arg.kind === 'set') {
        if (arg.elem.kind === 'simp') {
            if (arg.value.length === 0)
                throw new Error(
                    `cleg: '${callee}': an empty simp{} set's own arity can't be determined - pass a ` +
                    `non-empty set, a string, or a sel value instead`);
            const n = (arg.value[0] as { value: BoardSimplex }).value.nodes.length - 1;
            for (const v of arg.value) {
                const actualN = (v as { value: BoardSimplex }).value.nodes.length - 1;
                if (actualN !== n)
                    throw new Error(
                        `cleg: '${callee}': a simp{} set must have uniform arity - got both simp ${n} ` +
                        `and simp ${actualN}`);
            }
            const wantKind = simpType(n);
            return { op: 'raw', type: wantKind, items: setValueToSelectedVals(wantKind, arg.value) };
        }
        const wantKind = selectorTypeBySetElem(arg.elem);
        if (!wantKind)
            throw new Error(
                `cleg: '${callee}': a selector set must be a set of number/edge/simp/quad, got a set of ${typeToString(arg.elem)}`);
        return { op: 'raw', type: wantKind, items: setValueToSelectedVals(wantKind, arg.value) };
    }
    throw new Error(`cleg: '${callee}': expected sel, string, or set, got ${typeToString(clegValueType(arg))}`);
}
