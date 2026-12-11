import { type ClegType, typeToString, type ClegValue } from '../clegBase.js';
import { fixedSignature, NUMBER_TYPE, EGR_TYPE, type BuiltinFunction } from './types.js';
import { resolveSelectorArg, resolveAnyKindSelectorArg } from './selector-args.js';
import {
    parseNodeSelector, parseEdgeSelector, parseTriangleSelector, parseQuadSelector, parseSimpSelector,
} from '../selectors/parse.js';
import {
    simpType, type FormSelector, simpN, type LocalReplaceSelector, type Selector, type BoardModifier,
    type BoardConfig,
} from '../types.js';
import { applyModifiers } from '../boards/modifiers.js';

export const modifierBuiltins: Record<string, BuiltinFunction> = Object.create(null);

const MOD_TYPE: ClegType = { kind: 'mod' };

// `rectify`/`truncate`/`globalCentralize`: zero-argument BoardModifier constructors, one per
// types.ts's own like-named BoardModifier kind - build the value directly (`{ kind: 'X' }`)
// rather than calling boards/replacements.ts's own rectify()/truncate()/globalCentralize() (those
// APPLY a modifier to a board immediately; these instead build the modifier value itself, to be
// applied later - see clegBase.ts's own top comment on the `mod` type).
modifierBuiltins.rectify = {
    checkCall: fixedSignature([], MOD_TYPE),
    call: () => ({ kind: 'mod', value: { kind: 'Rectify' } }),
};
modifierBuiltins.truncate = {
    checkCall: fixedSignature([], MOD_TYPE),
    call: () => ({ kind: 'mod', value: { kind: 'Truncate' } }),
};
modifierBuiltins.globalCentralize = {
    checkCall: fixedSignature([], MOD_TYPE),
    call: () => ({ kind: 'mod', value: { kind: 'GlobalCentralize' } }),
};

// `edgeSplit`/`mergeClose`/`scale`: one-number-argument BoardModifier constructors, same
// "build the value, don't apply it" rationale as rectify/globalCentralize above.
modifierBuiltins.edgeSplit = {
    checkCall: fixedSignature([NUMBER_TYPE], MOD_TYPE),
    call: ([n]) => ({ kind: 'mod', value: { kind: 'EdgeSplit', splitN: (n as { value: number }).value } }),
};
modifierBuiltins.mergeClose = {
    checkCall: fixedSignature([NUMBER_TYPE], MOD_TYPE),
    call: ([d]) => ({ kind: 'mod', value: { kind: 'MergeClose', dist: (d as { value: number }).value } }),
};
modifierBuiltins.scale = {
    checkCall: fixedSignature([NUMBER_TYPE], MOD_TYPE),
    call: ([f]) => ({ kind: 'mod', value: { kind: 'Scale', factor: (f as { value: number }).value } }),
};

// `nis(X)`/`eis(X)`: build a NodeInducedSubgraph/EdgeInducedSubgraph BoardModifier - `X` (a `sel` or
// `string`, resolved via resolveSelectorArg above) becomes that modifier's own `sel: Selector`
// field. Same family as triangleForm/quadForm just below (construct the value, don't apply it), but
// simpler - no `w`, and the selector is mandatory rather than optional (NodeInducedSubgraph/
// EdgeInducedSubgraph's own `sel` field isn't `?`). Unlike a `number{}`/`edge{}` set (nis/eis's own
// earlier, since-removed third accepted shape), there's no Selector grammar production for "exactly
// this literal set of nodes/edges" (see clegBase.ts's own top comment history), so a real
// NodeInducedSubgraph/EdgeInducedSubgraph modifier value can only ever hold a genuine Selector.
function inducedSubgraphModCheckCall(callee: string, argTypes: ClegType[]): ClegType {
    if (argTypes.length !== 1)
        throw new Error(`cleg: '${callee}' expects 1 argument(s), got ${argTypes.length}`);
    if (argTypes[0].kind !== 'sel' && argTypes[0].kind !== 'string' && argTypes[0].kind !== 'set')
        throw new Error(`cleg: '${callee}' argument 1: expected sel, string, or set, got ${typeToString(argTypes[0])}`);
    return MOD_TYPE;
}
modifierBuiltins.nis = {
    checkCall: inducedSubgraphModCheckCall,
    call: ([arg]) => (
        { kind: 'mod', value: { kind: 'NodeInducedSubgraph', sel: resolveSelectorArg('nis', arg, 'node', parseNodeSelector) } }
    ),
};
modifierBuiltins.eis = {
    checkCall: inducedSubgraphModCheckCall,
    call: ([arg]) => (
        { kind: 'mod', value: { kind: 'EdgeInducedSubgraph', sel: resolveSelectorArg('eis', arg, 'edge', parseEdgeSelector) } }
    ),
};

// `triangleForm(w, [selArg])`/`quadForm(w, [selArg])`/`quadDiagForm(w, [selArg])`/
// `quadKnightForm(w, [selArg])`/`quadBishopForm(w, [selArg])`: builds a TriangleForm/QuadForm/
// QuadDiagForm/QuadKnightForm/QuadBishopForm BoardModifier - `selArg` (a `sel`, `string`, or `set`,
// resolved via resolveSelectorArg) restricts which triangles/quads get replaced, mirroring each
// kind's own optional `sel?: Selector` field exactly - omitted, every one found gets replaced.
// Variable-arity (1 or 2 args) rather than fixedSignature(...), to mirror that optionality exactly.
function formModCheckCall(callee: string, argTypes: ClegType[]): ClegType {
    if (argTypes.length !== 1 && argTypes.length !== 2)
        throw new Error(`cleg: '${callee}' expects 1 or 2 argument(s), got ${argTypes.length}`);
    if (argTypes[0].kind !== 'number')
        throw new Error(`cleg: '${callee}' argument 1: expected number, got ${typeToString(argTypes[0])}`);
    if (argTypes.length === 2 && argTypes[1].kind !== 'sel' && argTypes[1].kind !== 'string' && argTypes[1].kind !== 'set')
        throw new Error(`cleg: '${callee}' argument 2: expected sel, string, or set, got ${typeToString(argTypes[1])}`);
    return MOD_TYPE;
}
modifierBuiltins.triangleForm = {
    checkCall: formModCheckCall,
    call: (args) => {
        const w = (args[0] as { value: number }).value;
        if (args.length === 1) return { kind: 'mod', value: { kind: 'TriangleForm', w } };
        const sel = resolveSelectorArg('triangleForm', args[1], simpType(2), parseTriangleSelector);
        return { kind: 'mod', value: { kind: 'TriangleForm', w, sel } };
    },
};
modifierBuiltins.quadForm = {
    checkCall: formModCheckCall,
    call: (args) => {
        const w = (args[0] as { value: number }).value;
        if (args.length === 1) return { kind: 'mod', value: { kind: 'QuadForm', w } };
        const sel = resolveSelectorArg('quadForm', args[1], 'quad', parseQuadSelector);
        return { kind: 'mod', value: { kind: 'QuadForm', w, sel } };
    },
};
modifierBuiltins.quadDiagForm = {
    checkCall: formModCheckCall,
    call: (args) => {
        const w = (args[0] as { value: number }).value;
        if (args.length === 1) return { kind: 'mod', value: { kind: 'QuadDiagForm', w } };
        const sel = resolveSelectorArg('quadDiagForm', args[1], 'quad', parseQuadSelector);
        return { kind: 'mod', value: { kind: 'QuadDiagForm', w, sel } };
    },
};
modifierBuiltins.quadKnightForm = {
    checkCall: formModCheckCall,
    call: (args) => {
        const w = (args[0] as { value: number }).value;
        if (args.length === 1) return { kind: 'mod', value: { kind: 'QuadKnightForm', w } };
        const sel = resolveSelectorArg('quadKnightForm', args[1], 'quad', parseQuadSelector);
        return { kind: 'mod', value: { kind: 'QuadKnightForm', w, sel } };
    },
};
modifierBuiltins.quadBishopForm = {
    checkCall: formModCheckCall,
    call: (args) => {
        const w = (args[0] as { value: number }).value;
        if (args.length === 1) return { kind: 'mod', value: { kind: 'QuadBishopForm', w } };
        const sel = resolveSelectorArg('quadBishopForm', args[1], 'quad', parseQuadSelector);
        return { kind: 'mod', value: { kind: 'QuadBishopForm', w, sel } };
    },
};

const FORMSEL_TYPE: ClegType = { kind: 'formsel' };

// The 5 real FormSelector branches, as their own cleg-facing type strings - lowercase-first, same
// convention LRS_TYPE_STRINGS below uses.
type FormSelTypeString = 'triForm' | 'quadForm' | 'quadDiagForm' | 'quadKnightForm' | 'quadBishopForm';
const FORMSEL_TYPE_STRINGS: readonly FormSelTypeString[] =
    ['triForm', 'quadForm', 'quadDiagForm', 'quadKnightForm', 'quadBishopForm'];

function isFormSelTypeString(s: string): s is FormSelTypeString {
    return (FORMSEL_TYPE_STRINGS as readonly string[]).includes(s);
}
const FORMSEL_KIND_OF: Record<FormSelTypeString, FormSelector['kind']> = {
    triForm: 'TriForm',
    quadForm: 'QuadForm',
    quadDiagForm: 'QuadDiagForm',
    quadKnightForm: 'QuadKnightForm',
    quadBishopForm: 'QuadBishopForm',
};

// `mkFormSel(typeStr, selArg?)`: builds a `formsel` value (a FormSelector - see types.ts's own
// doc comment) of the branch named by `typeStr` ("triForm", "quadForm", "quadDiagForm",
// "quadKnightForm", or "quadBishopForm") -
// `selArg` (a `sel`, `string`, or `set`, resolved via resolveAnyKindSelectorArg since the wanted
// kind depends on `typeStr`'s own runtime value, not something checkCall can see ahead of time)
// restricts which faces it names; omitted, every one found is named. `typeStr`'s own validity, and
// whether `selArg` actually matches the kind `typeStr` implies (simp 2 for "triForm", quad for every
// other type string), are only checked at evaluation time - checkCall only ever sees
// `typeStr`'s TYPE (string), never its runtime value (same reason mkLRS's own `typeStr` above can't
// be validated statically either).
function mkFormSelCheckCall(callee: string, argTypes: ClegType[]): ClegType {
    if (argTypes.length !== 1 && argTypes.length !== 2)
        throw new Error(`cleg: '${callee}' expects 1 or 2 argument(s), got ${argTypes.length}`);
    if (argTypes[0].kind !== 'string')
        throw new Error(`cleg: '${callee}' argument 1: expected string, got ${typeToString(argTypes[0])}`);
    if (argTypes.length === 2 && argTypes[1].kind !== 'sel' && argTypes[1].kind !== 'string' && argTypes[1].kind !== 'set')
        throw new Error(`cleg: '${callee}' argument 2: expected sel, string, or set, got ${typeToString(argTypes[1])}`);
    return FORMSEL_TYPE;
}
modifierBuiltins.mkFormSel = {
    checkCall: mkFormSelCheckCall,
    call: (args) => {
        const typeStr = (args[0] as { value: string }).value;
        if (!isFormSelTypeString(typeStr))
            throw new Error(`cleg: 'mkFormSel' argument 1: unknown form selector type '${typeStr}' - expected one of ${FORMSEL_TYPE_STRINGS.join('/')}`);
        const sel = args.length === 2 ? resolveAnyKindSelectorArg('mkFormSel', args[1]) : undefined;
        const wantType = typeStr === 'triForm' ? simpType(2) : 'quad';
        if (sel && sel.type !== wantType)
            throw new Error(`cleg: 'mkFormSel' expects a ${typeStr === 'triForm' ? 'triangle (simp 2)' : 'quad'} selector for '${typeStr}', got a '${sel.type}' selector`);
        return { kind: 'formsel', value: { kind: FORMSEL_KIND_OF[typeStr], sel } };
    },
};

// `form(w, formsel[])`: builds a Form BoardModifier - `w` (the shared lattice width) plus an array of
// `formsel` values (each built by mkFormSel above), mirroring genericForm's own (bc, w, sels)
// signature (genericForm itself accepts an empty `sels` as a no-op). A plain `formsel[]` array
// parameter (fixedSignature(...), same as `localReplace`'s own `lrs[]`) rather than variadic raw
// selector arguments - every `formsel` argument here already shares the exact same type, so (unlike
// the old design, back when a bare `sel`/`string`/`set` argument's own tri-or-quad kind could only be
// checked at evaluation time) there's no longer any reason for `form` to accept anything BUT an
// array of already-kind-tagged values.
modifierBuiltins.form = {
    checkCall: fixedSignature([NUMBER_TYPE, { kind: 'array', elem: FORMSEL_TYPE }], MOD_TYPE),
    call: ([wVal, selsVal]) => {
        const w = (wVal as { value: number }).value;
        const sels = (selsVal as { value: ClegValue[] }).value.map(v => (v as { value: FormSelector }).value);
        return { kind: 'mod', value: { kind: 'Form', w, sels } };
    },
};

const LRS_TYPE: ClegType = { kind: 'lrs' };

// The 5 real LocalReplaceSelector branches, as their own cleg-facing type strings - lowercase-first,
// matching cleg's own general "identifiers/keywords start lowercase" convention (unlike the internal
// LocalReplaceSelector['kind'] tags themselves, which stay PascalCase like every other BoardModifier
// kind - see LRS_KIND_OF below for the mapping between the two). `simpCentralize`/`simpCentering`
// deliberately carry no arity of their own here (unlike LocalReplaceSelector's own `n` field) - see
// mkLRS's own doc comment for why.
type LRSTypeString = 'quadCentralize' | 'quadCentering' | 'quadOctarize' | 'simpCentralize' | 'simpCentering';
const LRS_TYPE_STRINGS: readonly LRSTypeString[] =
    ['quadCentralize', 'quadCentering', 'quadOctarize', 'simpCentralize', 'simpCentering'];

function isLRSTypeString(s: string): s is LRSTypeString {
    return (LRS_TYPE_STRINGS as readonly string[]).includes(s);
}
// Maps each cleg-facing LRS type string to its own LocalReplaceSelector['kind'] tag - split into a
// Quad-family and a Simp-family map (rather than one Record<LRSTypeString, ...>) purely so mkLRS's
// own call() below, once it's branched on which family typeStr is, gets back a properly narrowed
// LocalReplaceSelector['kind'] subset instead of the full 5-kind union.
const QUAD_LRS_KIND_OF: Record<'quadCentralize' | 'quadCentering' | 'quadOctarize', 'QuadCentralize' | 'QuadCentering' | 'QuadOctarize'> = {
    quadCentralize: 'QuadCentralize',
    quadCentering: 'QuadCentering',
    quadOctarize: 'QuadOctarize',
};
const SIMP_LRS_KIND_OF: Record<'simpCentralize' | 'simpCentering', 'SimpCentralize' | 'SimpCentering'> = {
    simpCentralize: 'SimpCentralize',
    simpCentering: 'SimpCentering',
};

// `mkLRS(typeStr, selArg?)`: builds an `lrs` value (a LocalReplaceSelector - see types.ts's
// own doc comment and clegBase.ts's own top comment on why this is a separate step from
// building the actual `mod`) of the branch named by `typeStr` (one of LRS_TYPE_STRINGS above) -
// `selArg` (a `sel`, `string`, or `set`, resolved via resolveAnyKindSelectorArg since the wanted kind
// depends on `typeStr`'s own runtime value, not something checkCall can see ahead of time) restricts
// which faces it names; omitted, every one found is named - EXCEPT for `simpCentralize`/
// `simpCentering`, whose own simplex arity (LocalReplaceSelector's own `n` field) is read off
// `selArg`'s own resolved kind (`simpN(sel.type)`) rather than a separate numeric argument, so
// `selArg` is only truly optional for the three Quad-family types - omitting it for a Simp-family
// `typeStr` throws at evaluation time (there's nothing left to infer `n` from). `typeStr`'s own
// validity is likewise only checked at evaluation time - checkCall only ever sees its TYPE (string),
// never its runtime value (same reason mkSimp/simpCentralize's own `n` above can't be validated
// statically either).
function mkLRSCheckCall(callee: string, argTypes: ClegType[]): ClegType {
    if (argTypes.length !== 1 && argTypes.length !== 2)
        throw new Error(`cleg: '${callee}' expects 1 or 2 argument(s), got ${argTypes.length}`);
    if (argTypes[0].kind !== 'string')
        throw new Error(`cleg: '${callee}' argument 1: expected string, got ${typeToString(argTypes[0])}`);
    if (argTypes.length === 2 && argTypes[1].kind !== 'sel' && argTypes[1].kind !== 'string' && argTypes[1].kind !== 'set')
        throw new Error(`cleg: '${callee}' argument 2: expected sel, string, or set, got ${typeToString(argTypes[1])}`);
    return LRS_TYPE;
}
modifierBuiltins.mkLRS = {
    checkCall: mkLRSCheckCall,
    call: (args) => {
        const typeStr = (args[0] as { value: string }).value;
        if (!isLRSTypeString(typeStr))
            throw new Error(`cleg: 'mkLRS' argument 1: unknown lrs type '${typeStr}' - expected one of ${LRS_TYPE_STRINGS.join('/')}`);
        const sel = args.length === 2 ? resolveAnyKindSelectorArg('mkLRS', args[1]) : undefined;
        if (typeStr === 'simpCentralize' || typeStr === 'simpCentering') {
            if (!sel)
                throw new Error(`cleg: 'mkLRS' requires argument 2 for '${typeStr}', to infer its own simplex arity from`);
            const n = simpN(sel.type);
            if (n === null)
                throw new Error(`cleg: 'mkLRS' expects a simp selector for '${typeStr}', got a '${sel.type}' selector`);
            return { kind: 'lrs', value: { kind: SIMP_LRS_KIND_OF[typeStr], n, sel } };
        }
        if (sel && sel.type !== 'quad')
            throw new Error(`cleg: 'mkLRS' expects a quad selector for '${typeStr}', got a '${sel.type}' selector`);
        return { kind: 'lrs', value: { kind: QUAD_LRS_KIND_OF[typeStr], sel } };
    },
};

// `localReplace(lrs[])`: builds a LocalReplace BoardModifier from an array of `lrs` values (each
// built by mkLRS above) - the one builtin that turns a list of `lrs` into the actual `mod`, mirroring
// boards/forms.ts's own genericLocalReplace(bc, selectors) signature. Unlike `form`/the old
// `centralize` (variadic, since each of THEIR own selector arguments can be a genuinely different
// type - sel/string/set - which a single array literal can't hold), every `lrs` argument here already
// shares the exact same type, so a plain `lrs[]` array parameter (fixedSignature(...), same as
// `modify`'s own `mod[]`) is both simpler and the more directly analogous precedent - localReplace's
// job is structurally identical to modify's: bundle N same-typed values into one next step.
modifierBuiltins.localReplace = {
    checkCall: fixedSignature([{ kind: 'array', elem: LRS_TYPE }], MOD_TYPE),
    call: ([lrsVal]) => {
        const selectors = (lrsVal as { value: ClegValue[] }).value.map(v => (v as { value: LocalReplaceSelector }).value);
        return { kind: 'mod', value: { kind: 'LocalReplace', selectors } };
    },
};

// `quadCentralize([selArg])`/`quadCentering([selArg])`/`quadOctarize([selArg])`/
// `simpCentralize(n[, selArg])`/`simpCentering(n[, selArg])`/`triCentralize([selArg])`/
// `triCentering([selArg])`: one-step shortcuts, each building a LocalReplace `mod` directly for its
// own single fixed shape - exactly `localReplace([mkLRS("...", selArg)])` (or, for the Simp-family
// two, `localReplace([mkLRS("...", selArg-carrying-arity-n)])`), skipping the `lrs`/`localReplace`
// step entirely, the same "just build the mod, no separate combinator step" convenience
// `triangleForm`/`quadForm` already have over genericForm/`form`. `quadCentering`/`simpCentering`/
// `triCentering` build the same hub-and-spoke shape as `quadCentralize`/`simpCentralize`/
// `triCentralize`, except the selected face's own original edges are dropped rather than kept (see
// LocalReplaceSelector's own doc comment, types.ts). `triCentralize`/`triCentering` are
// `simpCentralize`/`simpCentering`'s own fixed-n=2 special cases, kept as their own named builtins
// for backward compatibility.
function localReplaceModCheckCall(callee: string, argTypes: ClegType[]): ClegType {
    if (argTypes.length !== 0 && argTypes.length !== 1)
        throw new Error(`cleg: '${callee}' expects 0 or 1 argument(s), got ${argTypes.length}`);
    if (argTypes.length === 1 && argTypes[0].kind !== 'sel' && argTypes[0].kind !== 'string' && argTypes[0].kind !== 'set')
        throw new Error(`cleg: '${callee}' argument 1: expected sel, string, or set, got ${typeToString(argTypes[0])}`);
    return MOD_TYPE;
}

function oneShapeMod(kind: 'QuadCentralize' | 'QuadCentering' | 'QuadOctarize', sel?: Selector): ClegValue {
    return { kind: 'mod', value: { kind: 'LocalReplace', selectors: [{ kind, sel }] } };
}
modifierBuiltins.quadCentralize = {
    checkCall: localReplaceModCheckCall,
    call: (args) => oneShapeMod('QuadCentralize',
        args.length === 1 ? resolveSelectorArg('quadCentralize', args[0], 'quad', parseQuadSelector) : undefined),
};
modifierBuiltins.quadCentering = {
    checkCall: localReplaceModCheckCall,
    call: (args) => oneShapeMod('QuadCentering',
        args.length === 1 ? resolveSelectorArg('quadCentering', args[0], 'quad', parseQuadSelector) : undefined),
};
modifierBuiltins.quadOctarize = {
    checkCall: localReplaceModCheckCall,
    call: (args) => oneShapeMod('QuadOctarize',
        args.length === 1 ? resolveSelectorArg('quadOctarize', args[0], 'quad', parseQuadSelector) : undefined),
};

function simpCentralizeModCheckCall(callee: string, argTypes: ClegType[]): ClegType {
    if (argTypes.length !== 1 && argTypes.length !== 2)
        throw new Error(`cleg: '${callee}' expects 1 or 2 argument(s), got ${argTypes.length}`);
    if (argTypes[0].kind !== 'number')
        throw new Error(`cleg: '${callee}' argument 1: expected number, got ${typeToString(argTypes[0])}`);
    if (argTypes.length === 2 && argTypes[1].kind !== 'sel' && argTypes[1].kind !== 'string' && argTypes[1].kind !== 'set')
        throw new Error(`cleg: '${callee}' argument 2: expected sel, string, or set, got ${typeToString(argTypes[1])}`);
    return MOD_TYPE;
}

function oneShapeSimpMod(kind: 'SimpCentralize' | 'SimpCentering', n: number, sel?: Selector): ClegValue {
    return { kind: 'mod', value: { kind: 'LocalReplace', selectors: [{ kind, n, sel }] } };
}
modifierBuiltins.simpCentralize = {
    checkCall: simpCentralizeModCheckCall,
    call: (args) => {
        const n = (args[0] as { value: number }).value;
        const sel = args.length === 2
            ? resolveSelectorArg('simpCentralize', args[1], simpType(n), (s) => parseSimpSelector(n, s)) : undefined;
        return oneShapeSimpMod('SimpCentralize', n, sel);
    },
};
modifierBuiltins.simpCentering = {
    checkCall: simpCentralizeModCheckCall,
    call: (args) => {
        const n = (args[0] as { value: number }).value;
        const sel = args.length === 2
            ? resolveSelectorArg('simpCentering', args[1], simpType(n), (s) => parseSimpSelector(n, s)) : undefined;
        return oneShapeSimpMod('SimpCentering', n, sel);
    },
};
modifierBuiltins.triCentralize = {
    checkCall: localReplaceModCheckCall,
    call: (args) => oneShapeSimpMod('SimpCentralize', 2,
        args.length === 1 ? resolveSelectorArg('triCentralize', args[0], simpType(2), parseTriangleSelector) : undefined),
};
modifierBuiltins.triCentering = {
    checkCall: localReplaceModCheckCall,
    call: (args) => oneShapeSimpMod('SimpCentering', 2,
        args.length === 1 ? resolveSelectorArg('triCentering', args[0], simpType(2), parseTriangleSelector) : undefined),
};

// `modify(mods, bc)`: applies every modifier in `mods`, in order, to `bc` - boards/modifiers.ts's
// own applyModifiers(), the one builtin that actually turns a list of `mod` values into a
// transformed board (every rectify/edgeSplit/.../form/nis/eis builtin above only constructs an
// opaque `mod` value, never applies one). `mods` is a plain array (`mod[]`), not a set - modifiers
// are meaningfully ordered and can repeat (e.g. `[scale(2), scale(2)]` is not the same as one
// `scale(4)`), neither of which a set would preserve.
modifierBuiltins.modify = {
    checkCall: fixedSignature([{ kind: 'array', elem: MOD_TYPE }, EGR_TYPE], EGR_TYPE),
    call: ([modsVal, egrVal], { random }) => {
        const mods = (modsVal as { value: ClegValue[] }).value.map(v => (v as { value: BoardModifier }).value);
        const bc = (egrVal as { value: BoardConfig }).value;
        return { kind: 'egr', value: applyModifiers(bc, mods, random) };
    },
};
