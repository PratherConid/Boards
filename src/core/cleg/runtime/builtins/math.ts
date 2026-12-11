import { fixedSignature, NUMBER_TYPE, type BuiltinFunction } from './types.js';
import { type ClegType, typeToString, type ClegValue } from '../clegBase.js';
import { spendSteps } from '../limits.js';

export const mathBuiltins: Record<string, BuiltinFunction> = Object.create(null);

// `randInt(a, b)`: an integer drawn uniformly from a..b inclusive - one draw from `random`, scaled
// the same way randomlyRemove()/randomlyTake() scale their own draws. Both arguments must be
// integers with a <= b, checked at evaluation time like range's own integer checks.
mathBuiltins.randInt = {
    checkCall: fixedSignature([NUMBER_TYPE, NUMBER_TYPE], NUMBER_TYPE),
    call(args, { random }) {
        const a = (args[0] as { value: number }).value;
        const b = (args[1] as { value: number }).value;
        [a, b].forEach((n, i) => {
            if (!Number.isSafeInteger(n))
                throw new Error(`cleg: 'randInt' argument ${i + 1} must be an integer, got ${n}`);
        });
        if (a > b)
            throw new Error(`cleg: 'randInt' requires a <= b, got ${a} > ${b}`);
        return { kind: 'number', value: a + Math.floor(random.next() * (b - a + 1)) };
    },
};

// `abs(x)`/`sqrt(x)`: fixed-signature `number -> number`, built with fixedSignature(...) like
// mkEdge/mkTri/mkQuad below. `sqrt` throws at evaluation time for a negative `x` (not statically
// knowable from `number`'s type alone) rather than returning NaN, matching every other cleg
// evaluation-time validity check (e.g. requireRepeatCount's own nonnegative-integer requirement).
mathBuiltins.abs = {
    checkCall: fixedSignature([NUMBER_TYPE], NUMBER_TYPE),
    call: ([x]) => ({ kind: 'number', value: Math.abs((x as { value: number }).value) }),
};
mathBuiltins.sqrt = {
    checkCall: fixedSignature([NUMBER_TYPE], NUMBER_TYPE),
    call: ([x]) => {
        const v = (x as { value: number }).value;
        if (v < 0) throw new Error(`cleg: 'sqrt' argument must be nonnegative, got ${v}`);
        return { kind: 'number', value: Math.sqrt(v) };
    },
};
// `trunc(x)`/`round(x)`: fixed-signature `number -> number` like abs above - Math.trunc/Math.round
// are both already total (defined and finite for every finite `x`), so neither needs a validity
// check the way sqrt's own negative-input case does.
mathBuiltins.trunc = {
    checkCall: fixedSignature([NUMBER_TYPE], NUMBER_TYPE),
    call: ([x]) => ({ kind: 'number', value: Math.trunc((x as { value: number }).value) }),
};
mathBuiltins.round = {
    checkCall: fixedSignature([NUMBER_TYPE], NUMBER_TYPE),
    call: ([x]) => ({ kind: 'number', value: Math.round((x as { value: number }).value) }),
};
// `pow(a, b)`: a^b, fixed-signature (number, number) -> number like abs/sqrt above.
mathBuiltins.pow = {
    checkCall: fixedSignature([NUMBER_TYPE, NUMBER_TYPE], NUMBER_TYPE),
    call: ([a, b]) => ({
        kind: 'number',
        value: Math.pow((a as { value: number }).value, (b as { value: number }).value),
    }),
};

// `sin`/`cos`/`tan`/`cot`/`sec`/`csc`: fixed-signature `number -> number` (radians), like abs/sqrt/
// pow above - cot/sec/csc are each the reciprocal of tan/cos/sin respectively, built straight from
// Math.tan/Math.cos/Math.sin rather than a separate identity; a zero denominator (e.g. csc(0)) is
// left to produce Infinity, same as pow's own unchecked division-like edge cases (e.g. pow(0, -1)),
// rather than singled out for a thrown error the way sqrt's negative-input case is.
function trigFn(f: (x: number) => number): BuiltinFunction {
    return {
        checkCall: fixedSignature([NUMBER_TYPE], NUMBER_TYPE),
        call: ([x]) => ({ kind: 'number', value: f((x as { value: number }).value) }),
    };
}
mathBuiltins.sin = trigFn(Math.sin);
mathBuiltins.cos = trigFn(Math.cos);
mathBuiltins.tan = trigFn(Math.tan);
mathBuiltins.cot = trigFn(x => 1 / Math.tan(x));
mathBuiltins.sec = trigFn(x => 1 / Math.cos(x));
mathBuiltins.csc = trigFn(x => 1 / Math.sin(x));

// `max(a, b, ...)`/`min(a, b, ...)`: either one-or-more `number` arguments, or a single `number[]`
// argument - two rather different call shapes sharing one result type (`number`), hence the
// hand-written checkCall rather than fixedSignature(...). The array form's own nonemptiness can't
// be checked here (an array's length isn't known until evaluation), so a zero-argument call is
// rejected right away (neither shape accepts it), while a zero-*length* array is only caught at
// evaluation time, in the `call` below.
function minMaxCheckCall(callee: string, argTypes: ClegType[]): ClegType {
    if (argTypes.length === 1 && argTypes[0].kind === 'array' && (argTypes[0] as { elem: ClegType }).elem.kind === 'number')
        return NUMBER_TYPE;
    if (argTypes.length >= 1 && argTypes.every(t => t.kind === 'number'))
        return NUMBER_TYPE;
    throw new Error(
        `cleg: '${callee}' expects one or more number arguments, or a single number[] argument, got (` +
        `${argTypes.map(typeToString).join(', ')})`);
}

// Builds max/min's own `call`, parameterized by `reduce` (Math.max/Math.min) and `name` (for the
// empty-array error message, since `call` itself isn't handed the callee name).
function makeMinMax(name: string, reduce: (a: number, b: number) => number): BuiltinFunction {
    return {
        checkCall: minMaxCheckCall,
        call(args) {
            let nums: number[];
            if (args.length === 1 && args[0].kind === 'array') {
                const arr = args[0] as { kind: 'array'; elem: ClegType; value: ClegValue[] };
                if (arr.value.length === 0)
                    throw new Error(`cleg: '${name}' requires a nonempty array, got an empty array`);
                nums = arr.value.map(v => (v as { kind: 'number'; value: number }).value);
            } else {
                nums = args.map(v => (v as { kind: 'number'; value: number }).value);
            }
            return { kind: 'number', value: nums.reduce(reduce) };
        },
    };
}
mathBuiltins.max = makeMinMax('max', (a, b) => Math.max(a, b));
mathBuiltins.min = makeMinMax('min', (a, b) => Math.min(a, b));

// `range(stop)`/`range(start, stop)`/`range(start, stop, step)`: builds a number[] with the same
// semantics as Python's range() - start defaults to 0, step defaults to 1, stop is exclusive.
// Variable-arity (1 to 3 args) like mkFormSel/formModCheckCall above, rather than fixedSignature(
// ...). Every argument must be an integer, and step must be nonzero - neither is statically
// knowable from `number`'s type alone, so (like sqrt's own nonnegativity check) both are checked
// at evaluation time instead.
function rangeCheckCall(callee: string, argTypes: ClegType[]): ClegType {
    if (argTypes.length < 1 || argTypes.length > 3)
        throw new Error(`cleg: '${callee}' expects 1 to 3 argument(s), got ${argTypes.length}`);
    argTypes.forEach((t, i) => {
        if (t.kind !== 'number')
            throw new Error(`cleg: '${callee}' argument ${i + 1} must be a number, got ${typeToString(t)}`);
    });
    return { kind: 'array', elem: NUMBER_TYPE };
}
mathBuiltins.range = {
    checkCall: rangeCheckCall,
    call(args) {
        const nums = args.map(a => (a as { value: number }).value);
        nums.forEach((n, i) => {
            if (!Number.isInteger(n))
                throw new Error(`cleg: 'range' argument ${i + 1} must be an integer, got ${n}`);
        });
        const [start, stop, step] =
            nums.length === 1 ? [0, nums[0]!, 1] :
            nums.length === 2 ? [nums[0]!, nums[1]!, 1] :
            [nums[0]!, nums[1]!, nums[2]!];
        if (step === 0)
            throw new Error(`cleg: 'range' step must not be zero`);
        const count = Math.max(0, Math.ceil((stop - start) / step));
        spendSteps(count);
        const values: ClegValue[] = [];
        if (step > 0)
            for (let n = start; n < stop; n += step) values.push({ kind: 'number', value: n });
        else
            for (let n = start; n > stop; n += step) values.push({ kind: 'number', value: n });
        return { kind: 'array', elem: NUMBER_TYPE, value: values };
    },
};
