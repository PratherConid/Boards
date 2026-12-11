import { type ClegType, type ClegValue, typeEquals, typeToString } from '../clegBase.js';
import type { ClegRandom } from '../random.js';

/** Interpreter services available to built-ins during one evaluation. */
export interface BuiltinContext {
    readonly random: ClegRandom;
    invoke(fn: Extract<ClegValue, { kind: 'func' }>, args: ClegValue[]): ClegValue;
}

/** Each built-in pairs its static signature check with its implementation. */
export interface BuiltinFunction {
    checkCall: (callee: string, argTypes: ClegType[]) => ClegType;
    call: (args: ClegValue[], context: BuiltinContext) => ClegValue;
}

/** Builds a BuiltinFunction's own checkCall from a fixed ClegType[] -> ClegType signature - shares
 * the arg-count/arg-type checking logic with clegCheck.ts's own user-function CallExpr case
 * (see checkExpr there) rather than duplicating it. */
export function fixedSignature(params: ClegType[], returnType: ClegType): BuiltinFunction['checkCall'] {
    return (callee, argTypes) => {
        if (argTypes.length !== params.length)
            throw new Error(`cleg: '${callee}' expects ${params.length} argument(s), got ${argTypes.length}`);
        argTypes.forEach((t, i) => {
            if (!typeEquals(t, params[i]))
                throw new Error(`cleg: '${callee}' argument ${i + 1}: expected ${typeToString(params[i])}, got ${typeToString(t)}`);
        });
        return returnType;
    };
}

export const NUMBER_TYPE: ClegType = { kind: 'number' };
export const STRING_TYPE: ClegType = { kind: 'string' };
export const EGR_TYPE: ClegType = { kind: 'egr' };
// The one ClegType for a simp value of any arity - see its own doc comment (clegBase.ts) on
// why it carries no `n`. Shared by mkTri/mkSimp/selectTriangle/selectSimp below.
export const SIMP_TYPE: ClegType = { kind: 'simp' };

export const EDGE_TYPE: ClegType = { kind: 'edge' };
export const QUAD_TYPE: ClegType = { kind: 'quad' };
