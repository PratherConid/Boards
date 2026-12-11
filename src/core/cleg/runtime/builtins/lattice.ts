import { type ClegType, typeEquals, typeToString } from '../clegBase.js';
import { NUMBER_TYPE, EGR_TYPE, type BuiltinFunction } from './types.js';
import { buildSubHcublat, econdCallback, buildSubHcublatCustomAdj, adjFnCallback } from './sublattice.js';

export const latticeBuiltins: Record<string, BuiltinFunction> = Object.create(null);

const HCUBLAT_BOUNDS_TYPE: ClegType = { kind: 'array', elem: { kind: 'array', elem: NUMBER_TYPE } };
const HCUBLAT_POINT_TYPE: ClegType = { kind: 'array', elem: NUMBER_TYPE };
const HCUBLAT_COND_TYPE: ClegType = { kind: 'func', params: [HCUBLAT_POINT_TYPE], returnType: { kind: 'bool' } };
const HCUBLAT_ECOND_TYPE: ClegType =
    { kind: 'func', params: [HCUBLAT_POINT_TYPE, HCUBLAT_POINT_TYPE], returnType: { kind: 'bool' } };
// `adjFn`'s own type (buildSubHcublatCustomAdj below): one point in, the list of OTHER points (as
// their own absolute coordinates) it should connect to, out.
const HCUBLAT_ADJFN_TYPE: ClegType =
    { kind: 'func', params: [HCUBLAT_POINT_TYPE], returnType: { kind: 'array', elem: HCUBLAT_POINT_TYPE } };

// `subHcublatB(bounds, cond)` / `subHcublatB(bounds, cond, econd)` / `subHcublatB(bounds, cond,
// adjFn)`: the first two build via buildSubHcublat (the 2-arg overload with a trivial econd, i.e.
// unchanged behavior from before econd existed; the econd overload with a real one, econdCallback
// above), the third via the wholly separate buildSubHcublatCustomAdj (adjFnCallback above) - see
// its own doc comment for why it isn't just a third mode of buildSubHcublat. The 3rd argument's own
// arity (1 param vs. 2) is what checkCall/call both use to tell the econd/adjFn overloads apart -
// their return types differ too (bool vs. number[][]), but arity alone is already unambiguous.
function subHcublatCheckCall(callee: string, argTypes: ClegType[]): ClegType {
    if (argTypes.length !== 2 && argTypes.length !== 3)
        throw new Error(`cleg: '${callee}' expects 2 or 3 argument(s), got ${argTypes.length}`);
    if (!typeEquals(argTypes[0], HCUBLAT_BOUNDS_TYPE))
        throw new Error(`cleg: '${callee}' argument 1: expected ${typeToString(HCUBLAT_BOUNDS_TYPE)}, got ${typeToString(argTypes[0])}`);
    if (!typeEquals(argTypes[1], HCUBLAT_COND_TYPE))
        throw new Error(`cleg: '${callee}' argument 2: expected ${typeToString(HCUBLAT_COND_TYPE)}, got ${typeToString(argTypes[1])}`);
    if (argTypes.length === 3 && !typeEquals(argTypes[2], HCUBLAT_ECOND_TYPE) && !typeEquals(argTypes[2], HCUBLAT_ADJFN_TYPE))
        throw new Error(
            `cleg: '${callee}' argument 3: expected ${typeToString(HCUBLAT_ECOND_TYPE)} or ` +
            `${typeToString(HCUBLAT_ADJFN_TYPE)}, got ${typeToString(argTypes[2])}`);
    return EGR_TYPE;
}
latticeBuiltins.subHcublatB = {
    checkCall: subHcublatCheckCall,
    call([boundsVal, condVal, thirdVal], globals) {
        if (!thirdVal) return buildSubHcublat(boundsVal, condVal, () => true, globals);
        const third = thirdVal as { params: ClegType[] };
        if (third.params.length === 2) return buildSubHcublat(boundsVal, condVal, econdCallback(thirdVal, globals), globals);
        return buildSubHcublatCustomAdj(boundsVal, condVal, adjFnCallback(thirdVal, globals), globals);
    },
};
