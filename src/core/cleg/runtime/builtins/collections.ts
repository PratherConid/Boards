import {
    typeToString, type ClegType, type ClegValue, SET_ELEM_KINDS, typeEquals, clegSetKey, makeClegSet,
} from '../clegBase.js';
import type { BoardEdge, BoardSimplex, BoardQuad } from '../types.js';
import { compareIndexLists, randomlyRemove, randomlyTake } from '../random.js';
import type { BuiltinFunction } from './types.js';

export const collectionBuiltins: Record<string, BuiltinFunction> = Object.create(null);

// `len`: an array's or set's length, as a `number` - its one argument may be an array or set of
// any element type, which a fixedSignature(...) can't express (there's no "any" ClegType), hence
// the hand-written checkCall/call pair here instead.
collectionBuiltins.len = {
    checkCall(callee, argTypes) {
        if (argTypes.length !== 1)
            throw new Error(`cleg: '${callee}' expects 1 argument(s), got ${argTypes.length}`);
        if (argTypes[0].kind !== 'array' && argTypes[0].kind !== 'set')
            throw new Error(
                `cleg: '${callee}' argument 1: expected an array or set, got ${typeToString(argTypes[0])}`);
        return { kind: 'number' };
    },
    call(args) {
        const v = args[0] as { kind: 'array' | 'set'; elem: ClegType; value: ClegValue[] };
        return { kind: 'number', value: v.value.length };
    },
};

// `has(x, e)`: whether `x` (a `T[]` or `T{}`) contains `e` (a `T`), as a `bool` - like `len`, its
// result depends on the actual argument types (here, argument 2's own required type, taken from
// argument 1's element type), hence the hand-written checkCall/call pair. `T` is restricted to
// SET_ELEM_KINDS (number/string/bool/edge/simp/quad) for BOTH `T[]` and `T{}` - even though an
// array's own element type is normally unrestricted, nothing outside SET_ELEM_KINDS has a defined
// equality in this language (e.g. `egr`: "no natural equality/hashing for a whole board", see
// clegBase.ts's own top comment on SET_ELEM_KINDS), so `has` can't be given a well-defined
// meaning for one either. Compares by clegSetKey, the same equality every set operation already uses.
function hasCheckCall(callee: string, argTypes: ClegType[]): ClegType {
    if (argTypes.length !== 2)
        throw new Error(`cleg: '${callee}' expects 2 argument(s), got ${argTypes.length}`);
    if (argTypes[0].kind !== 'array' && argTypes[0].kind !== 'set')
        throw new Error(
            `cleg: '${callee}' argument 1: expected an array or set, got ${typeToString(argTypes[0])}`);
    const elem = (argTypes[0] as { elem: ClegType }).elem;
    if (!SET_ELEM_KINDS.has(elem.kind))
        throw new Error(
            `cleg: '${callee}' argument 1: element type ${typeToString(elem)} has no defined equality - only ` +
            `number/string/bool/edge/simp/quad elements are supported`);
    if (!typeEquals(argTypes[1], elem))
        throw new Error(
            `cleg: '${callee}' argument 2: expected ${typeToString(elem)} (the element type of argument 1), got ` +
            `${typeToString(argTypes[1])}`);
    return { kind: 'bool' };
}
collectionBuiltins.has = {
    checkCall: hasCheckCall,
    call(args) {
        const container = args[0] as { kind: 'array' | 'set'; elem: ClegType; value: ClegValue[] };
        const key = clegSetKey(args[1]);
        return { kind: 'bool', value: container.value.some(v => clegSetKey(v) === key) };
    },
};

// `toSet(arr)`: `T[] -> T{}` for any T with a defined equality (SET_ELEM_KINDS, same restriction
// as `has` above) - deduplicates via makeClegSet, the same helper every other set-building
// operation (set literals, setUnion, ...) already uses, so duplicate elements collapse the same way
// they would anywhere else a T{} is built.
function toSetCheckCall(callee: string, argTypes: ClegType[]): ClegType {
    if (argTypes.length !== 1)
        throw new Error(`cleg: '${callee}' expects 1 argument(s), got ${argTypes.length}`);
    if (argTypes[0].kind !== 'array')
        throw new Error(`cleg: '${callee}' argument 1: expected an array, got ${typeToString(argTypes[0])}`);
    const elem = (argTypes[0] as { elem: ClegType }).elem;
    if (!SET_ELEM_KINDS.has(elem.kind))
        throw new Error(
            `cleg: '${callee}' argument 1: element type ${typeToString(elem)} has no defined equality - only ` +
            `number/string/bool/edge/simp/quad elements are supported`);
    return { kind: 'set', elem };
}
collectionBuiltins.toSet = {
    checkCall: toSetCheckCall,
    call: ([arr]) => {
        const a = arr as { elem: ClegType; value: ClegValue[] };
        return makeClegSet(a.elem, a.value);
    },
};

// `randRmN`/`randRmP`: both `(T{}, number) -> T{}`, differing only in how the second argument
// becomes a removal count - share this one checkCall rather than duplicating its arg-count/
// arg-type checks. Like `len`, their result type depends on the actual argument type (here, the
// whole input set type passes through unchanged), so they need a hand-written checkCall rather
// than fixedSignature(...).
function randRmCheckCall(callee: string, argTypes: ClegType[]): ClegType {
    if (argTypes.length !== 2)
        throw new Error(`cleg: '${callee}' expects 2 argument(s), got ${argTypes.length}`);
    if (argTypes[0].kind !== 'set')
        throw new Error(`cleg: '${callee}' argument 1: expected a set, got ${typeToString(argTypes[0])}`);
    if (argTypes[1].kind !== 'number')
        throw new Error(`cleg: '${callee}' argument 2: expected number, got ${typeToString(argTypes[1])}`);
    return argTypes[0];
}

// The canonical order the four builtins below put a set's elements in before handing them to
// randomlyRemove()/randomlyTake() (see randomlyRemove's own doc comment on why) - every element of
// one set shares a SET_ELEM_KINDS kind, compared by value: numbers numerically, strings by UTF-16
// code unit, false before true, edge/simp/quad by their own canonical node fields.
function compareClegSetElems(a: ClegValue, b: ClegValue): number {
    const order = <T>(x: T, y: T) => (x < y ? -1 : x > y ? 1 : 0);
    switch (a.kind) {
        case 'number': return order(a.value, (b as { value: number }).value);
        case 'string': return order(a.value, (b as { value: string }).value);
        case 'bool': return order(Number(a.value), Number((b as { value: boolean }).value));
        case 'edge': {
            const y = (b as { value: BoardEdge }).value;
            return compareIndexLists([a.value.n1, a.value.n2], [y.n1, y.n2]);
        }
        case 'simp': return compareIndexLists(a.value.nodes, (b as { value: BoardSimplex }).value.nodes);
        case 'quad': {
            const x = a.value, y = (b as { value: BoardQuad }).value;
            return compareIndexLists([x.n1, x.n2, x.n3, x.n4], [y.n1, y.n2, y.n3, y.n4]);
        }
        default:
            // Unreachable in a program that has passed typecheckCleg - see clegSetKey's own default.
            throw new Error(`cleg: '${a.kind}' cannot be a set element`);
    }
}

// Randomly (uniformly) removes `count` elements from a set of any element type, mirroring
// selectors/parse.ts's own `(rrmn <num> SEL)` selector semantics - reuses that file's own
// randomlyRemove() rather than reimplementing the same partial shuffle.
collectionBuiltins.randRmN = {
    checkCall: randRmCheckCall,
    call(args, { random }) {
        const s = args[0] as { kind: 'set'; elem: ClegType; value: ClegValue[] };
        const count = (args[1] as { value: number }).value;
        if (!Number.isInteger(count) || count < 0)
            throw new Error(`cleg: 'randRmN' count must be a nonnegative integer, got ${count}`);
        return { kind: 'set', elem: s.elem, value: randomlyRemove(s.value, count, compareClegSetElems, random) };
    },
};

// Randomly removes a fixed portion of a set - `frac` (a nonnegative float, not necessarily <= 1)
// times the set's own size, rounded down - mirroring selectors/parse.ts's own `(rrmp <num> SEL)`
// exactly (including that a `frac` big enough to exceed the set's size just empties it, via
// randomlyRemove's own clamp, same as rrmp's own behavior).
collectionBuiltins.randRmP = {
    checkCall: randRmCheckCall,
    call(args, { random }) {
        const s = args[0] as { kind: 'set'; elem: ClegType; value: ClegValue[] };
        const frac = (args[1] as { value: number }).value;
        if (!Number.isFinite(frac) || frac < 0)
            throw new Error(`cleg: 'randRmP' portion must be a nonnegative number, got ${frac}`);
        return {
            kind: 'set', elem: s.elem,
            value: randomlyRemove(s.value, Math.floor(frac * s.value.length), compareClegSetElems, random),
        };
    },
};

// `randTakeN`/`randTakeP`: the take-instead-of-remove counterparts of randRmN/randRmP just above -
// same (T{}, number) -> T{} shape (reuses randRmCheckCall), same wording of every check, but calls
// random.ts's own randomlyTake() instead of randomlyRemove(), so `count`/`frac` picks how
// many elements are KEPT rather than how many are dropped.
collectionBuiltins.randTakeN = {
    checkCall: randRmCheckCall,
    call(args, { random }) {
        const s = args[0] as { kind: 'set'; elem: ClegType; value: ClegValue[] };
        const count = (args[1] as { value: number }).value;
        if (!Number.isInteger(count) || count < 0)
            throw new Error(`cleg: 'randTakeN' count must be a nonnegative integer, got ${count}`);
        return { kind: 'set', elem: s.elem, value: randomlyTake(s.value, count, compareClegSetElems, random) };
    },
};

collectionBuiltins.randTakeP = {
    checkCall: randRmCheckCall,
    call(args, { random }) {
        const s = args[0] as { kind: 'set'; elem: ClegType; value: ClegValue[] };
        const frac = (args[1] as { value: number }).value;
        if (!Number.isFinite(frac) || frac < 0)
            throw new Error(`cleg: 'randTakeP' portion must be a nonnegative number, got ${frac}`);
        return {
            kind: 'set', elem: s.elem,
            value: randomlyTake(s.value, Math.floor(frac * s.value.length), compareClegSetElems, random),
        };
    },
};
