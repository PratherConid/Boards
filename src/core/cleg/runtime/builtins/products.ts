import { type ClegType, typeToString, type ClegValue, type ProdSelector } from '../clegBase.js';
import { fixedSignature, EGR_TYPE, type BuiltinFunction } from './types.js';
import { resolveAnyKindSelectorArg, resolveSelectorArg } from './selector-args.js';
import { parseNodeSelector, parseEdgeSelector } from '../selectors/parse.js';
import type { BoardConfig } from '../types.js';
import { makeFullProductIndex, evalProdSelector } from '../boards/products.js';

export const productBuiltins: Record<string, BuiltinFunction> = Object.create(null);

const PSEL_TYPE: ClegType = { kind: 'psel' };

function psBaseCheckCall(callee: string, argTypes: ClegType[]): ClegType {
    if (argTypes.length !== 2)
        throw new Error(`cleg: '${callee}' expects 2 argument(s), got ${argTypes.length}`);
    if (argTypes[0].kind !== 'number')
        throw new Error(`cleg: '${callee}' argument 1: expected number, got ${typeToString(argTypes[0])}`);
    if (argTypes[1].kind !== 'sel' && argTypes[1].kind !== 'string' && argTypes[1].kind !== 'set')
        throw new Error(`cleg: '${callee}' argument 2: expected sel, string, or set, got ${typeToString(argTypes[1])}`);
    return PSEL_TYPE;
}
// `psAll()`: every node of the full product, unrestricted - see ProdSelector's own 'all' doc
// comment.
productBuiltins.psAll = {
    checkCall: fixedSignature([], PSEL_TYPE),
    call: () => ({ kind: 'psel', value: { op: 'all' } }),
};

// `psBase(number, X)`: "every full-product node whose `number`-th coordinate is kept by X, every
// other coordinate unrestricted" - see ProdSelector's own doc comment for what X may be. X is a
// `sel`, a bare `string` (parsed via resolveAnyKindSelectorArg below - kind inferred bottom-up from
// the text itself, same as form/mkSel), or a `set`.
productBuiltins.psBase = {
    checkCall: psBaseCheckCall,
    call: ([numberVal, arg]) => {
        const number = (numberVal as { value: number }).value;
        if (!Number.isInteger(number) || number < 0)
            throw new Error(`cleg: psBase: number must be a nonnegative integer, got ${number}`);
        const sel = resolveAnyKindSelectorArg('psBase', arg);
        return { kind: 'psel', value: { op: 'base', number, sel } };
    },
};

function psBaseNECheckCall(callee: string, argTypes: ClegType[]): ClegType {
    if (argTypes.length !== 3)
        throw new Error(`cleg: '${callee}' expects 3 argument(s), got ${argTypes.length}`);
    if (argTypes[0].kind !== 'number')
        throw new Error(`cleg: '${callee}' argument 1: expected number, got ${typeToString(argTypes[0])}`);
    if (argTypes[1].kind !== 'sel' && argTypes[1].kind !== 'string' && argTypes[1].kind !== 'set')
        throw new Error(`cleg: '${callee}' argument 2: expected sel, string, or set, got ${typeToString(argTypes[1])}`);
    if (argTypes[2].kind !== 'sel' && argTypes[2].kind !== 'string' && argTypes[2].kind !== 'set')
        throw new Error(`cleg: '${callee}' argument 3: expected sel, string, or set, got ${typeToString(argTypes[2])}`);
    return PSEL_TYPE;
}
// `psBaseNE(number, nodeX, edgeX)`: like `psBase` above, but takes two selectors instead of one -
// `nodeX` (a node selector) and `edgeX` (an edge selector), each resolved against its own FIXED
// wantKind (resolveSelectorArg, same as nis/eis - unlike `psBase`'s own single, any-kind argument)
// rather than either accepting whatever kind the value turns out to be. The restricted board is
// edgeX's own edge-induced subgraph, plus whichever extra nodes nodeX selects (see
// restrictBoardByNodeAndEdgeSelector) - a node nodeX selects survives even with no kept incident
// edge.
productBuiltins.psBaseNE = {
    checkCall: psBaseNECheckCall,
    call: ([numberVal, nodeArg, edgeArg]) => {
        const number = (numberVal as { value: number }).value;
        if (!Number.isInteger(number) || number < 0)
            throw new Error(`cleg: psBaseNE: number must be a nonnegative integer, got ${number}`);
        const nodeSel = resolveSelectorArg('psBaseNE', nodeArg, 'node', parseNodeSelector);
        const edgeSel = resolveSelectorArg('psBaseNE', edgeArg, 'edge', parseEdgeSelector);
        return { kind: 'psel', value: { op: 'baseNE', number, nodeSel, edgeSel } };
    },
};

// `psUnion(items)`/`psInter(items)`: fixed-signature (psel[] -> psel) - a plain array, not a set,
// mirroring modify's own mods array (see its own doc comment) and the underlying Selector grammar's
// own (union SEL...)/(inter SEL...), which are similarly plain lists.
productBuiltins.psUnion = {
    checkCall: fixedSignature([{ kind: 'array', elem: PSEL_TYPE }], PSEL_TYPE),
    call: ([itemsVal]) => ({
        kind: 'psel',
        value: {
            op: 'union',
            items: (itemsVal as { value: ClegValue[] }).value.map(v => (v as { value: ProdSelector }).value),
        },
    }),
};
productBuiltins.psInter = {
    checkCall: fixedSignature([{ kind: 'array', elem: PSEL_TYPE }], PSEL_TYPE),
    call: ([itemsVal]) => ({
        kind: 'psel',
        value: {
            op: 'inter',
            items: (itemsVal as { value: ClegValue[] }).value.map(v => (v as { value: ProdSelector }).value),
        },
    }),
};
// `psDiff(a, b)`: fixed-signature (psel, psel -> psel).
productBuiltins.psDiff = {
    checkCall: fixedSignature([PSEL_TYPE, PSEL_TYPE], PSEL_TYPE),
    call: ([a, b]) => ({
        kind: 'psel',
        value: {
            op: 'diff',
            a: (a as { value: ProdSelector }).value,
            b: (b as { value: ProdSelector }).value,
        },
    }),
};

// `multiProd(boards, psel)`: the N-ary Cartesian product of `boards` (an egr[]), restricted to
// exactly the subgraph `psel` denotes - see evalProdSelector's own doc comment for the full
// algorithm. `boards` must be non-empty - an N-ary product of zero factors has no principled
// definition here.
productBuiltins.multiProd = {
    checkCall: fixedSignature([{ kind: 'array', elem: EGR_TYPE }, PSEL_TYPE], EGR_TYPE),
    call: ([boardsVal, pselVal], { random }) => {
        const boards = (boardsVal as { value: ClegValue[] }).value.map(v => (v as { value: BoardConfig }).value);
        if (boards.length === 0) throw new Error(`cleg: multiProd: boards must be non-empty`);
        const fpi = makeFullProductIndex(boards);
        const psel = (pselVal as { value: ProdSelector }).value;
        return { kind: 'egr', value: evalProdSelector(boards, fpi, psel, random).bc };
    },
};
