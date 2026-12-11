import {
    type ClegValue, type Expr, type FunctionDecl, type Block, type Stmt, clegValueType, makeClegSet,
    BINARY_OPERATOR_OVERLOADS, type ClegType, type ClegProgram, typeToString,
} from './clegBase.js';
import { spendSteps, withinClegBudget } from './limits.js';
import { ClegRandom } from './random.js';
import { BUILTIN_FUNCTIONS } from './builtins/registry.js';
import { typecheckCleg } from './clegCheck.js';
import { parseCleg } from './clegParser.js';
import type { BoardConfig } from './types.js';
import type { BuiltinContext } from './builtins/types.js';

interface ValueEnv { vars: Map<string, ClegValue>; parent: ValueEnv | null; }

// Mirrors clegCheck.ts's own lookupVarType `| undefined` convention - evalExpr's own
// Identifier/CallExpr cases need to tell "not a local variable" apart from "found" (falling back to
// a top-level function reference/call in the former case), unlike lookupValue/setValue below, which
// are always used where typecheckCleg already guarantees the variable exists.
function lookupValueOptional(env: ValueEnv, name: string): ClegValue | undefined {
    for (let e: ValueEnv | null = env; e; e = e.parent) { const v = e.vars.get(name); if (v) return v; }
    return undefined;
}

function lookupValue(env: ValueEnv, name: string): ClegValue {
    const v = lookupValueOptional(env, name);
    // Unreachable in a program that has passed typecheckCleg - every Identifier/AssignStmt there
    // already resolved to a declared variable.
    if (!v) throw new Error(`cleg: undeclared variable '${name}'`);
    return v;
}

/** Mutates `name`'s existing binding in place, in whichever env of the chain declared it - unlike
 * VarDecl's own `env.vars.set` (which always creates a fresh binding in the innermost scope), this
 * walks up to the declaring scope first so an assignment inside a nested block/if-branch is visible
 * to the enclosing scope that declared the variable, not just shadowed locally. */
function setValue(env: ValueEnv, name: string, value: ClegValue): void {
    for (let e: ValueEnv | null = env; e; e = e.parent) {
        if (e.vars.has(name)) { e.vars.set(name, value); return; }
    }
    // Unreachable in a program that has passed typecheckCleg - see lookupValue above.
    throw new Error(`cleg: undeclared variable '${name}'`);
}

/** Deep-clones an array value's own array structure (recursively, for a nested `T[][]`) so indexed
 * mutation (`arr[i] = x;`, see evalStmt's own AssignStmt case) can never be observed through another
 * variable that was previously assigned `= arr` or received it as a function argument - this
 * language's arrays are value types, not shared references (see clegBase.ts's own top
 * comment). Every other ClegValue kind either can't be mutated in place at all, or (an array ELEMENT
 * that isn't itself an array - a number/egr/sel/set/... ) can only ever be wholesale REPLACED via an
 * indexed assignment, never mutated internally - so only the array *structure* itself needs a fresh
 * copy, not every value reachable from it; called at every site a value is bound to a (potentially
 * long-lived, aliasable) variable - VarDecl's init, a whole-value AssignStmt, and a function
 * argument's own param binding - a no-op passthrough for anything that isn't (or doesn't contain) an
 * array. */
function cloneArrayValue(v: ClegValue): ClegValue {
    if (v.kind !== 'array') return v;
    spendSteps(v.value.length);
    return { kind: 'array', elem: v.elem, value: v.value.map(cloneArrayValue) };
}

/** Validates that `idx` is a usable index into an array of `length` elements, returning it - shared
 * by evalExpr's own IndexExpr (read) case and evalStmt's own indexed AssignStmt (write) case, so
 * both report an out-of-bounds index the same way. */
function validateArrayIndex(idx: number, length: number): number {
    if (!Number.isInteger(idx) || idx < 0 || idx >= length)
        throw new Error(`cleg: array index ${idx} out of bounds for array of length ${length}`);
    return idx;
}

/** Interleaves `suppliedArgs` (in order) into `boundArgs`' own `null` ("still uninstantiated")
 * slots, producing the full argument list the original function actually needs - used by evalExpr's
 * own CallExpr case whenever it calls through a `func` value, whether that value is a plain
 * function-pointer reference (every slot `null`, so this is just `suppliedArgs` unchanged) or a
 * partial application (see ClegValue's own 'func' doc comment) - one shared interleaving rule for
 * both, rather than treating them as two different cases. */
function fillHoles(boundArgs: (ClegValue | null)[], suppliedArgs: ClegValue[]): ClegValue[] {
    let i = 0;
    return boundArgs.map(b => (b === null ? suppliedArgs[i++] : b));
}

/** Merges a partial-application CallExpr's own `args` (at least one is a HoleExpr) into `boundArgs`'
 * own currently-open (`null`) slots, in order - evaluating each non-hole argument now (once,
 * eagerly) and leaving each hole slot open, producing the NEW boundArgs for the resulting (possibly
 * still-partial) closure. Mirrors clegCheck.ts's own checkPartialApplication "same merge
 * either way" reasoning: starting from a fresh all-`null` boundArgs (a bare top-level function name,
 * nothing bound yet) or an existing value's own boundArgs (a plain pointer, still all-`null`, or an
 * already-partial closure) is the exact same operation, just a different starting point. */
function mergeBoundArgs(boundArgs: (ClegValue | null)[], args: Expr[], env: ValueEnv, globals: GlobalInfo): (ClegValue | null)[] {
    let j = 0;
    return boundArgs.map(b => {
        if (b !== null) return b;
        const a = args[j++];
        return a.kind === 'HoleExpr' ? null : cloneArrayValue(evalExpr(a, env, globals));
    });
}

type UserFuncTable = Record<string, FunctionDecl>;

// Per-run state every evaluation function threads through alongside its ValueEnv - the program's
// own top-level functions, and the random generator every random selector/builtin/board modifier
// draws from (one per run, so a run's draws depend only on its own seed).
interface GlobalInfo extends BuiltinContext {
    readonly funcs: UserFuncTable;
}

// Thrown to unwind out of nested blocks/if-statements on `return` - always caught by
// callUserFunction below, never escapes runCleg itself.
class ReturnSignal { constructor(public value: ClegValue) {} }
// Thrown by BreakStmt/ContinueStmt to unwind out of nested blocks/if-statements up to the innermost
// enclosing ForStmt/WhileStmt's own try/catch (see evalStmt's own ForStmt/WhileStmt cases) - never
// escapes past there in a program that has passed typecheckCleg (checkStmt's own `inLoop` check
// already rejected either one outside a loop). A ReturnSignal thrown from inside a loop body is
// neither of these, so it passes straight through both catches unchanged, all the way up to
// callUserFunction, exactly as if the loop weren't there.
class BreakSignal {}
class ContinueSignal {}

function evalBlock(block: Block, parent: ValueEnv, globals: GlobalInfo): void {
    const env: ValueEnv = { vars: new Map(), parent };
    for (const stmt of block.stmts) evalStmt(stmt, env, globals);
}

function evalStmt(stmt: Stmt, env: ValueEnv, globals: GlobalInfo): void {
    spendSteps();
    switch (stmt.kind) {
        case 'VarDecl':
            env.vars.set(stmt.name, cloneArrayValue(evalExpr(stmt.init, env, globals)));
            return;
        case 'AssignStmt': {
            const value = cloneArrayValue(evalExpr(stmt.value, env, globals));
            if (stmt.indices.length === 0) {
                setValue(env, stmt.name, value);
                return;
            }
            // Walk down into the array named `stmt.name`, following every index but the last (each
            // of which - checkStmt's own AssignStmt case already guarantees - lands on another
            // array), then mutate the final slot in place. `target` is the SAME object stored in
            // `env` (lookupValue never copies), which is safe to mutate directly precisely because
            // cloneArrayValue already guarantees nothing else aliases it (see that function's own
            // doc comment).
            let target = lookupValue(env, stmt.name) as { kind: 'array'; value: ClegValue[] };
            for (let i = 0; i < stmt.indices.length - 1; i++) {
                const idxValue = (evalExpr(stmt.indices[i], env, globals) as { kind: 'number'; value: number }).value;
                const idx = validateArrayIndex(idxValue, target.value.length);
                target = target.value[idx] as { kind: 'array'; value: ClegValue[] };
            }
            const lastIdxValue =
                (evalExpr(stmt.indices[stmt.indices.length - 1], env, globals) as { kind: 'number'; value: number }).value;
            const lastIdx = validateArrayIndex(lastIdxValue, target.value.length);
            target.value[lastIdx] = value;
            return;
        }
        case 'IfStmt': {
            const cond = evalExpr(stmt.cond, env, globals) as { kind: 'bool'; value: boolean };
            if (cond.value) evalBlock(stmt.then, env, globals);
            else if (stmt.else_) stmt.else_.kind === 'Block' ? evalBlock(stmt.else_, env, globals) : evalStmt(stmt.else_, env, globals);
            return;
        }
        case 'ForStmt': {
            // One scope for the whole loop (init's own variable, if any, persists across every
            // iteration) - body gets its own further-nested scope each iteration via evalBlock,
            // same as any other BLOCK - see ForStmt's own doc comment. The try/catch around
            // evalBlock is BreakStmt/ContinueStmt's own unwind target (see BreakSignal/
            // ContinueSignal's own doc comment) - `continue` still runs `update` below before the
            // next `cond` check, exactly like real C++; `break` skips straight past the loop
            // entirely, never running `update` again.
            const loopEnv: ValueEnv = { vars: new Map(), parent: env };
            if (stmt.init) evalStmt(stmt.init, loopEnv, globals);
            while (!stmt.cond || (evalExpr(stmt.cond, loopEnv, globals) as { kind: 'bool'; value: boolean }).value) {
                spendSteps();
                try {
                    evalBlock(stmt.body, loopEnv, globals);
                } catch (e) {
                    if (e instanceof BreakSignal) break;
                    if (!(e instanceof ContinueSignal)) throw e;
                }
                if (stmt.update) evalStmt(stmt.update, loopEnv, globals);
            }
            return;
        }
        case 'WhileStmt': {
            // Same BreakStmt/ContinueStmt unwind target as ForStmt above - see its own comment.
            while ((evalExpr(stmt.cond, env, globals) as { kind: 'bool'; value: boolean }).value) {
                try {
                    evalBlock(stmt.body, env, globals);
                } catch (e) {
                    if (e instanceof BreakSignal) break;
                    if (!(e instanceof ContinueSignal)) throw e;
                }
            }
            return;
        }
        case 'BreakStmt':
            throw new BreakSignal();
        case 'ContinueStmt':
            throw new ContinueSignal();
        case 'ReturnStmt':
            throw new ReturnSignal(evalExpr(stmt.value, env, globals));
        case 'ExprStmt':
            evalExpr(stmt.expr, env, globals);
            return;
        case 'Block':
            evalBlock(stmt, env, globals);
            return;
    }
}

function evalExpr(expr: Expr, env: ValueEnv, globals: GlobalInfo): ClegValue {
    spendSteps();
    switch (expr.kind) {
        case 'NumberLit': return { kind: 'number', value: expr.value };
        case 'StringLit': return { kind: 'string', value: expr.value };
        case 'BoolLit': return { kind: 'bool', value: expr.value };
        case 'Identifier': {
            const v = lookupValueOptional(env, expr.name);
            if (v) return v;
            // Not a variable - a bare reference to one of program's own top-level functions, used as
            // a function-pointer value (checkExpr already confirmed this resolves and is func-typed).
            const fn = globals.funcs[expr.name];
            return {
                kind: 'func', params: fn.params.map(p => p.type), returnType: fn.returnType, name: expr.name,
                boundArgs: fn.params.map(() => null),
            };
        }
        case 'ArrayLit': {
            const values = expr.elements.map(e => evalExpr(e, env, globals));
            // typecheckCleg already rejected an empty or mixed-element-type literal, so the first
            // value's own type is always the array's element type.
            return { kind: 'array', elem: clegValueType(values[0]), value: values };
        }
        case 'SetLit': {
            const values = expr.elements.map(e => evalExpr(e, env, globals));
            // typecheckCleg already rejected an empty, mixed-element-type, or non-SET_ELEM_KINDS
            // literal, so the first value's own type is always the set's element type.
            return makeClegSet(clegValueType(values[0]), values);
        }
        case 'CallExpr': {
            if (expr.args.some(a => a.kind === 'HoleExpr')) {
                // Partial application - checkExpr already confirmed expr.callee names either a
                // top-level function or a local func-typed variable (never a builtin) whenever any
                // arg is '#'. mergeBoundArgs evaluates each non-hole argument now (once, eagerly),
                // exactly like an ordinary call's own arguments - cloneArrayValue matters here for
                // the same reason it does at any other site a value is bound into a (potentially
                // long-lived) slot: `boundArgs` itself, held inside the resulting closure, is exactly
                // such a slot. Starting from a variable's own boundArgs (rather than a fresh all-null
                // one) is what lets this further-apply an already-partial closure.
                const varValue = lookupValueOptional(env, expr.callee);
                const fv = varValue?.kind === 'func' ? varValue : undefined;
                const name = fv ? fv.name : expr.callee;
                const fn = globals.funcs[name];
                const startingBoundArgs = fv ? fv.boundArgs : fn.params.map(() => null);
                const boundArgs = mergeBoundArgs(startingBoundArgs, expr.args, env, globals);
                const holeParams = fn.params.filter((_, i) => boundArgs[i] === null).map(p => p.type);
                return { kind: 'func', params: holeParams, returnType: fn.returnType, name, boundArgs };
            }
            const args = expr.args.map(a => evalExpr(a, env, globals));
            const builtin = BUILTIN_FUNCTIONS[expr.callee];
            if (builtin) return builtin.call(args, globals);
            // A local variable of func type shadows a same-named top-level function - see checkExpr's
            // own CallExpr case, which already required this to resolve the same way. fillHoles
            // handles a plain (never-partially-applied) function value transparently, since its own
            // `boundArgs` is all `null`.
            const varValue = lookupValueOptional(env, expr.callee);
            if (varValue?.kind === 'func') return globals.invoke(varValue, args);
            return callUserFunction(globals.funcs[expr.callee], args, globals);
        }
        case 'BinaryExpr': {
            // `&&`/`||` short-circuit here, before ever reaching BINARY_OPERATOR_OVERLOADS below -
            // see BinOp's own doc comment. checkExpr already required both operands to be bool, so
            // the short-circuited result is always just whichever side actually determines it: `&&`
            // returns false without evaluating `right` at all if `left` is already false, otherwise
            // `right`'s own value; `||` is the mirror image.
            if (expr.op === '&&' || expr.op === '||') {
                const l = (evalExpr(expr.left, env, globals) as { kind: 'bool'; value: boolean }).value;
                if (expr.op === '&&') return l ? evalExpr(expr.right, env, globals) : { kind: 'bool', value: false };
                return l ? { kind: 'bool', value: true } : evalExpr(expr.right, env, globals);
            }
            const l = evalExpr(expr.left, env, globals);
            const r = evalExpr(expr.right, env, globals);
            for (const overload of BINARY_OPERATOR_OVERLOADS[expr.op]) {
                const m = overload.match(clegValueType(l), clegValueType(r));
                if (m) return m.eval(l, r);
            }
            // Unreachable in a program that has passed typecheckCleg.
            throw new Error(`cleg: operator '${expr.op}' has no overload for these operand types at runtime`);
        }
        case 'UnaryExpr': {
            if (expr.op === '-') {
                const v = (evalExpr(expr.operand, env, globals) as { kind: 'number'; value: number }).value;
                return { kind: 'number', value: -v };
            }
            const v = (evalExpr(expr.operand, env, globals) as { kind: 'bool'; value: boolean }).value;
            return { kind: 'bool', value: !v };
        }
        case 'NilExpr': return { kind: 'array', elem: expr.type, value: [] };
        case 'IndexExpr': {
            const arr = evalExpr(expr.array, env, globals) as { kind: 'array'; elem: ClegType; value: ClegValue[] };
            const idxValue = (evalExpr(expr.index, env, globals) as { kind: 'number'; value: number }).value;
            const idx = validateArrayIndex(idxValue, arr.value.length);
            return arr.value[idx];
        }
        // Unreachable - CallExpr's own case above always filters HoleExpr args out before recursing
        // into evalExpr for the rest; the parser never produces one anywhere else.
        case 'HoleExpr':
            throw new Error(`cleg: '#' is only valid as an argument in a partial-application call`);
    }
}

function callUserFunction(fn: FunctionDecl, args: ClegValue[], globals: GlobalInfo): ClegValue {
    // cloneArrayValue here (not just at the call site's own VarDecl/AssignStmt) is what makes an
    // array argument a genuine value-copy rather than a reference to the caller's own array, exactly
    // like passing one to another variable - see cloneArrayValue's own doc comment.
    const env: ValueEnv = { vars: new Map(fn.params.map((p, i) => [p.name, cloneArrayValue(args[i])])), parent: null };
    try {
        evalBlock(fn.body, env, globals);
    } catch (e) {
        if (e instanceof ReturnSignal) return e.value;
        throw e;
    }
    throw new Error(`cleg: function '${fn.name}' fell off its own end without a 'return'`);
}

/** Check the whole program before evaluating top-level statements in a shared scope. */
export function runClegProgram(program: ClegProgram, seed: number): ClegValue {
    typecheckCleg(program, BUILTIN_FUNCTIONS);
    return withinClegBudget(() => evaluateProgram(program, seed));
}

function evaluateProgram(program: ClegProgram, seed: number | null): ClegValue {
    const funcs: UserFuncTable = Object.create(null);
    for (const fn of program.functions) funcs[fn.name] = fn;
    // Every random builtin (rrmn/randRmN/...) draws from this one generator, so a run is fully
    // determined by (program, seed).
    const globals: GlobalInfo = {
        funcs, random: new ClegRandom(seed),
        invoke: (fn, args) => callUserFunction(funcs[fn.name], fillHoles(fn.boundArgs, args), globals),
    };

    // One env shared across every top-level TopStmt - see typecheckCleg's own matching env.
    const env: ValueEnv = { vars: new Map(), parent: null };
    let result: ClegValue | undefined;
    for (const stmt of program.stmts) {
        if (stmt.kind === 'ExprStmt') result = evalExpr(stmt.expr, env, globals);
        else evalStmt(stmt, env, globals);
    }
    return result!; // typecheckCleg already required the last top-level statement to be an ExprStmt
}

/** Parses `source`, then runs it via runClegProgram - see that function's own doc comment. */
export function runCleg(source: string, seed: number): ClegValue {
    return runClegProgram(parseCleg(source), seed);
}

/** A board program must return an embedded graph (egr). */
export function typecheckClegAsBoard(program: ClegProgram): void {
    const t = typecheckCleg(program, BUILTIN_FUNCTIONS);
    if (t.kind !== 'egr') throw new Error(`cleg: a board description must produce an egr, got ${typeToString(t)}`);
}

/** Check and evaluate a board program with a single seeded random stream. */
export function buildBoardFromCleg(program: ClegProgram, seed: number | null): BoardConfig {
    typecheckClegAsBoard(program);
    return withinClegBudget(() => (evaluateProgram(program, seed) as { kind: 'egr'; value: BoardConfig }).value);
}
