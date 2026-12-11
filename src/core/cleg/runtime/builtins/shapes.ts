import { fixedSignature, NUMBER_TYPE, SIMP_TYPE, type BuiltinFunction, EDGE_TYPE, QUAD_TYPE } from './types.js';
import { makeBoardEdge, makeBoardSimplex, makeBoardQuad, type BoardConfig, simpType, simpN } from '../types.js';
import { type ClegType, typeToString, type ClegValue, makeClegSet } from '../clegBase.js';
import { resolveAnyKindSelectorArg, resolveSelectorArg } from './selector-args.js';
import {
    parseNodeSelector, parseEdgeSelector, parseTriangleSelector, parseQuadSelector,
} from '../selectors/parse.js';
import { selectNode, selectEdge, selectTriangle, selectSimp, selectQuad } from '../selectors/evaluate.js';

export const shapeBuiltins: Record<string, BuiltinFunction> = Object.create(null);

// `mkEdge`/`mkTri`/`mkQuad`: build an edge/simp/quad from node indices, canonicalized exactly as
// types.ts's own makeBoardEdge/makeBoardSimplex/makeBoardQuad do (mkQuad's arguments must
// already be in cycle order, same requirement as makeBoardQuad's own - see its doc comment). All
// three are fixed-signature (number, ..., number) -> edge/simp/quad, so they're built with
// fixedSignature(...) like the board constructors above rather than needing a hand-written
// checkCall - mkTri is kept as fixed-3-argument sugar for mkSimp (below).
shapeBuiltins.mkEdge = {
    checkCall: fixedSignature([NUMBER_TYPE, NUMBER_TYPE], { kind: 'edge' }),
    call: ([a, b]) => ({
        kind: 'edge',
        value: makeBoardEdge((a as { value: number }).value, (b as { value: number }).value),
    }),
};
shapeBuiltins.mkTri = {
    checkCall: fixedSignature([NUMBER_TYPE, NUMBER_TYPE, NUMBER_TYPE], SIMP_TYPE),
    call: ([a, b, c]) => ({
        kind: 'simp',
        value: makeBoardSimplex(
            [(a as { value: number }).value, (b as { value: number }).value, (c as { value: number }).value]),
    }),
};

// `mkSimp(n1, ..., nK)`: builds a simp (K-1)-simplex from K >= 3 node indices - the general
// counterpart of mkTri above. Its own arity is only ever known at the VALUE level
// (BoardSimplex.nodes.length) - the return ClegType is always the same erased SIMP_TYPE regardless
// of K, which is exactly what lets this accept any K >= 3 with one hand-written checkCall rather
// than needing a family of fixed-arity builtins (see clegBase.ts's own top comment on why
// simp's ClegType is erased).
function mkSimpCheckCall(callee: string, argTypes: ClegType[]): ClegType {
    if (argTypes.length < 3)
        throw new Error(`cleg: '${callee}' expects at least 3 arguments (a simplex needs >= 2 arity, i.e. >= 3 nodes), got ${argTypes.length}`);
    argTypes.forEach((t, i) => {
        if (t.kind !== 'number')
            throw new Error(`cleg: '${callee}' argument ${i + 1} must be a number, got ${typeToString(t)}`);
    });
    return SIMP_TYPE;
}
shapeBuiltins.mkSimp = {
    checkCall: mkSimpCheckCall,
    call: (args) => {
        const nodes = args.map(a => (a as { value: number }).value);
        return { kind: 'simp', value: makeBoardSimplex(nodes) };
    },
};
shapeBuiltins.mkQuad = {
    checkCall: fixedSignature([NUMBER_TYPE, NUMBER_TYPE, NUMBER_TYPE, NUMBER_TYPE], { kind: 'quad' }),
    call: ([a, b, c, d]) => ({
        kind: 'quad',
        value: makeBoardQuad(
            (a as { value: number }).value, (b as { value: number }).value,
            (c as { value: number }).value, (d as { value: number }).value),
    }),
};

// `mkSel(X)`: builds a selector from X - a `string` (parsed via selectors/parse.ts's own context-free
// parseSelector, whichever kind it turns out to be bottom-up - see that file's own top comment) or a
// `set` (of number/edge/simp/quad, wrapped into a `raw` Selector, its own kind read off the set's own
// element type), resolved via resolveAnyKindSelectorArg below exactly like psBase's own selector
// argument - there's no separate `kind` argument anymore, since a Selector already self-describes its
// own kind, so reading it off X directly replaces the old design where mkSel had to be told which
// kind to parse X as. For "every object of some kind K", pass the text "(all K)" directly rather than
// omitting an argument - there's no longer a second, optional argument to omit either. Hand-written
// checkCall (rather than fixedSignature(...)) since X's own accepted type isn't just one fixed
// ClegType, and `sel` isn't parameterized by kind at the type level (see ClegType's own 'sel' doc
// comment).
function mkSelCheckCall(callee: string, argTypes: ClegType[]): ClegType {
    if (argTypes.length !== 1)
        throw new Error(`cleg: '${callee}' expects 1 argument(s), got ${argTypes.length}`);
    if (argTypes[0].kind !== 'string' && argTypes[0].kind !== 'set')
        throw new Error(`cleg: '${callee}' argument 1: expected string or set, got ${typeToString(argTypes[0])}`);
    return { kind: 'sel' };
}
shapeBuiltins.mkSel = {
    checkCall: mkSelCheckCall,
    call: ([arg]) => {
        const sel = resolveAnyKindSelectorArg('mkSel', arg);
        return { kind: 'sel', selType: sel.type, value: sel };
    },
};

// `selectNode(X, bc)`/`selectEdge(X, bc)`/`selectTriangle(X, bc)`/`selectQuad(X, bc)`/
// `selectSimp(X, bc)`: evaluates a selector (`X`, a `sel`, `string`, or `set` - resolved via
// resolveSelectorArg/resolveAnyKindSelectorArg above, same convention as nis/eis/triangleForm/
// quadForm) against a real board `bc`, returning the exact set of nodes/edges/triangles/quads/
// simplices it selects (selectors/evaluate.ts's own selectNode/selectEdge/selectTriangle/selectQuad/
// selectSimp do the actual work) - unlike nis/eis (which build a NodeInducedSubgraph/
// EdgeInducedSubgraph BoardModifier to apply LATER via modify(...)), this evaluates the selector
// immediately against a real board and hands back the result as an ordinary cleg set, so a program
// can inspect/combine/count (len) it directly. `selectNode`/`selectEdge`/`selectTriangle`/
// `selectQuad` are one builtin per FIXED kind (rather than a single overloaded name) because `sel`'s
// own ClegType carries no kind at the type level (see clegBase.ts's own top comment) -
// checkCall only ever sees argument TYPES, never runtime values, so there's no way for one
// `select(X, bc)` to know ahead of time which of number{}/edge{}/simp{}/quad{} it should return.
// `selectSimp` sidesteps this differently: it accepts ANY simp arity (X's own Selector.type, read
// off the actual text/value, decides which), and can do this specifically because simp's own
// ClegType is erased (no `n` - see its own doc comment) - the return type is always the same
// `simp{}` regardless of which arity X turns out to select, so there's no "which of several
// possible types" ambiguity for checkCall to resolve in the first place.
function selectSetCheckCall(elemType: ClegType): BuiltinFunction['checkCall'] {
    return (callee, argTypes) => {
        if (argTypes.length !== 2)
            throw new Error(`cleg: '${callee}' expects 2 argument(s), got ${argTypes.length}`);
        if (argTypes[0].kind !== 'sel' && argTypes[0].kind !== 'string' && argTypes[0].kind !== 'set')
            throw new Error(`cleg: '${callee}' argument 1: expected sel, string, or set, got ${typeToString(argTypes[0])}`);
        if (argTypes[1].kind !== 'egr')
            throw new Error(`cleg: '${callee}' argument 2: expected egr, got ${typeToString(argTypes[1])}`);
        return { kind: 'set', elem: elemType };
    };
}
shapeBuiltins.selectNode = {
    checkCall: selectSetCheckCall(NUMBER_TYPE),
    call: ([arg, egrVal], { random }) => {
        const sel = resolveSelectorArg('selectNode', arg, 'node', parseNodeSelector);
        const bc = (egrVal as { value: BoardConfig }).value;
        const nodes = [...selectNode(bc.adj, bc.emb.pos, sel, random)].map((n): ClegValue => ({ kind: 'number', value: n }));
        return makeClegSet(NUMBER_TYPE, nodes);
    },
};
shapeBuiltins.selectEdge = {
    checkCall: selectSetCheckCall(EDGE_TYPE),
    call: ([arg, egrVal], { random }) => {
        const sel = resolveSelectorArg('selectEdge', arg, 'edge', parseEdgeSelector);
        const bc = (egrVal as { value: BoardConfig }).value;
        const edges = selectEdge(bc.adj, bc.emb.pos, sel, random).map((e): ClegValue => ({ kind: 'edge', value: e }));
        return makeClegSet(EDGE_TYPE, edges);
    },
};
shapeBuiltins.selectTriangle = {
    checkCall: selectSetCheckCall(SIMP_TYPE),
    call: ([arg, egrVal], { random }) => {
        const sel = resolveSelectorArg('selectTriangle', arg, simpType(2), parseTriangleSelector);
        const bc = (egrVal as { value: BoardConfig }).value;
        const tris = selectTriangle(bc.adj, bc.emb.pos, sel, random).map((t): ClegValue => ({ kind: 'simp', value: t }));
        return makeClegSet(SIMP_TYPE, tris);
    },
};
// `selectSimp(X, bc)`: the general, any-arity counterpart of selectTriangle above - X is resolved
// via resolveAnyKindSelectorArg (like mkSel/form/centralize), whichever arity its own text/value
// turns out to be, then checked (at evaluation time, not statically - see this section's own top
// comment) to actually be SOME simp N and not e.g. a node/edge/quad selector.
shapeBuiltins.selectSimp = {
    checkCall: selectSetCheckCall(SIMP_TYPE),
    call: ([arg, egrVal], { random }) => {
        const sel = resolveAnyKindSelectorArg('selectSimp', arg);
        if (simpN(sel.type) === null)
            throw new Error(`cleg: 'selectSimp' expects a simp selector, got a '${sel.type}' selector`);
        const bc = (egrVal as { value: BoardConfig }).value;
        const simps = selectSimp(bc.adj, bc.emb.pos, sel, random).map((t): ClegValue => ({ kind: 'simp', value: t }));
        return makeClegSet(SIMP_TYPE, simps);
    },
};
shapeBuiltins.selectQuad = {
    checkCall: selectSetCheckCall(QUAD_TYPE),
    call: ([arg, egrVal], { random }) => {
        const sel = resolveSelectorArg('selectQuad', arg, 'quad', parseQuadSelector);
        const bc = (egrVal as { value: BoardConfig }).value;
        const quads = selectQuad(bc.adj, bc.emb.pos, sel, random).map((q): ClegValue => ({ kind: 'quad', value: q }));
        return makeClegSet(QUAD_TYPE, quads);
    },
};
