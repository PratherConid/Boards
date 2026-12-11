import { type SelectorType, simpN, simpType, type Selector } from '../types.js';
import type { ConvCmpOp } from './convert.js';

// A tiny S-expression language for selecting a subset of a board's nodes, edges, simplices, or
// quads (a "simplex"/"quad" here is exactly what topology.ts's findSimplices()/
// findQuads() finds - see BoardSimplex/BoardQuad in types.ts). A "simp N" selector denotes
// N+1-node simplices (cliques) - "tri" is accepted everywhere as sugar for "simp 2" (parses to the
// identical Selector, evaluates identically). Grammar (SEL):
//
//   (union SEL...)          -- set union of one or more operands, all the same kind
//   (inter SEL...)          -- set intersection of one or more operands, all the same kind
//   (diff SEL SEL)          -- set difference (left minus right) - always exactly two operands,
//                               both the same kind
//   (compl SEL)             -- complement, within all objects of whichever kind SEL selects from
//   (more [<num>] SEL)      -- node/edge only: expands SEL's own result outward by <num> steps (a
//                               nonnegative integer, default 1 if omitted), repeating the one-step
//                               expansion that many times: for a node selector, one step adds every
//                               node reachable via one edge from the current selection; for an edge
//                               selector, one step adds every edge sharing a node with a currently
//                               selected edge - either way, SEL's own result stays included too, and
//                               0 steps is a no-op
//   (all <node|edge|simp N|tri|quad>)  -- every object of the given kind ("tri" is sugar for "simp 2")
//   (none <node|edge|simp N|tri|quad>) -- no objects of that kind
//   (deg <eq|gt|lt> <num>)  -- node selector only: nodes whose degree is =/>/< a given nonnegative
//                               integer
//   (conva <node|edge|simp N|tri|quad> SEL) -- converts SEL (of whichever kind SEL itself turns out
//                               to be - its "from" kind) into the given kind (its "to" kind, named
//                               explicitly since nothing else determines it): a "to" object is
//                               selected iff ALL of its associated "from" objects are selected. Two
//                               objects (of possibly different kinds) are associated iff one's own
//                               node set is completely contained in the other's - always well-defined
//                               for two differing kinds, since node/edge/simp-N/quad have strictly
//                               increasing-or-unrelated arity (1/2/N+1/4), so containment can only
//                               run from the smaller-arity one into the larger. Converting a kind to
//                               itself (including simp M -> simp M) is a no-op (SEL is returned
//                               as-is); simp <-> quad (of any N, including tri) has no meaningful
//                               association and is rejected; simp M <-> simp N for M != N is allowed,
//                               via the same general containment rule.
//   (conve <node|edge|simp N|tri|quad> SEL) -- same as conva, but a "to" object is selected iff AT
//                               LEAST ONE of its associated "from" objects is selected
//   (convlt <node|edge|simp N|tri|quad> <num> SEL)  -- the threshold-counting generalization of
//                               conva/conve: a "to" object is selected iff the COUNT of its
//                               associated "from" objects that are selected is <(convlt)/=(conveq)/
//                               >(convgt) <num> (a nonnegative integer)
//   (conveq <node|edge|simp N|tri|quad> <num> SEL)  -- see convlt just above
//   (convgt <node|edge|simp N|tri|quad> <num> SEL)  -- see convlt just above
//   (convclt <node|edge|simp N|tri|quad> <num> SEL) -- same as convlt, but counts associated "from"
//                               objects that are NOT selected instead ("c" for "complement") - so
//                               e.g. (conva K SEL) is exactly (convceq K 0 SEL) (zero NOT-selected
//                               associated - i.e. every one of them is), and (conve K SEL) is exactly
//                               (convgt K 0 SEL) (more than zero selected)
//   (convceq <node|edge|simp N|tri|quad> <num> SEL) -- see convclt just above
//   (convcgt <node|edge|simp N|tri|quad> <num> SEL) -- see convclt just above
//   (rrmn <num> SEL)        -- randomly removes exactly num (a nonnegative integer) items from SEL's
//                               own result, uniformly at random
//   (rrmp <num> SEL)        -- randomly removes a fixed portion of SEL's own result: num (a
//                               nonnegative float) times SEL's own result size, rounded down
//   (rpkn <num> SEL)        -- the pick-instead-of-remove counterpart of rrmn: randomly keeps
//                               exactly num (a nonnegative integer) items from SEL's own result,
//                               uniformly at random, dropping the rest
//   (rpkp <num> SEL)        -- the pick-instead-of-remove counterpart of rrmp: randomly keeps a
//                               fixed portion of SEL's own result: num (a nonnegative float) times
//                               SEL's own result size, rounded down
//
// `union`/`inter`/`diff`/`compl`/`all`/`none`/`rrmn`/`rrmp`/`rpkn`/`rpkp` are polymorphic across
// every kind; `more` is polymorphic across node/edge only (no adjacency notion is defined here for
// simplices/quads); `conva`/`conve` convert between any two kinds, naming the RESULT (the "to")
// kind via their own leading node/edge/simp-N/tri/quad token (the "from" kind is instead read off
// of SEL itself, once SEL has been parsed - see below) - except simp <-> quad, which is rejected,
// and a kind converted to itself, which is a no-op (SEL passes through unchanged, not wrapped in a
// conva/conve node at all).
//
// Every Selector node (one monolithic type, below) carries its own `type` (which kind of set it
// denotes). Type inference is bottom-up: parseSelExpr(c) takes no expected-kind parameter at all -
// each case determines its own `type` from what it just parsed (an operand's own already-parsed
// `type`, propagated up unchanged for union/inter/diff/compl/more/rrmn/rrmp/rpkn/rpkp; the explicit leading
// token for conva/conve's "to" kind; hardcoded 'node' for deg, since that's the only kind it's ever
// valid for) rather than being told what `type` to parse as by its caller. Two consequences of this
// follow directly from there being no operand (and therefore nothing to infer from) to fall back on:
// `all`/`none` must name their own kind explicitly (there's no longer a parsing context to infer it
// from), and `union`/`inter` require at least one operand (a zero-operand union/inter has nothing to
// infer ITS kind from either - `(all <kind>)`/`(none <kind>)` already cover those identity cases
// directly, so a bare `(union)`/`(inter)` is simply redundant, not just unparseable). `deg` (node
// only) and `more` (node/edge only) still reject any other kind, just checked AFTER parsing their
// own operand (via its own inferred `type`) rather than before, since there's no longer a `type`
// context to check against up front. parseNodeSelector()/parseEdgeSelector()/
// parseTriangleSelector()/parseQuadSelector() below parse via the one context-free parseSelExpr(c)
// and then check the RESULT's own `type` against what each of them promises to return - the mirror
// image of the old top-down scheme, where that same check was made impossible to fail by construction.
// The evaluators in evaluate.ts also check the result type for programmatically built selectors.

// '(' and ')' are always their own token, even with no surrounding whitespace (e.g. "(deg eq 5)");
// every other maximal run of non-whitespace, non-paren characters is one token.
function tokenize(s: string): string[] {
    const tokens: string[] = [];
    let i = 0;
    while (i < s.length) {
        const c = s[i];
        if (/\s/.test(c)) { i++; continue; }
        if (c === '(' || c === ')') { tokens.push(c); i++; continue; }
        let j = i + 1;
        while (j < s.length && !/\s/.test(s[j]) && s[j] !== '(' && s[j] !== ')') j++;
        tokens.push(s.slice(i, j));
        i = j;
    }
    return tokens;
}

class ParseCursor {
    private pos = 0;
    constructor(private tokens: string[]) {}

    peek(): string | undefined { return this.tokens[this.pos]; }
    atEnd(): boolean { return this.pos >= this.tokens.length; }

    next(): string {
        if (this.atEnd()) throw new Error('selector: unexpected end of input');
        return this.tokens[this.pos++];
    }

    expect(tok: string): void {
        const t = this.next();
        if (t !== tok) throw new Error(`selector: expected '${tok}', got '${t}'`);
    }
}

// Shared numeric-argument validation for (deg .../rrmn ...)'s count and (rrmp ...)'s portion -
// `context` names the argument in the thrown error (e.g. "(deg ...) argument").
function nextNonnegInt(c: ParseCursor, context: string): number {
    const tok = c.next();
    const n = Number(tok);
    if (!Number.isInteger(n) || n < 0)
        throw new Error(`selector: ${context} must be a nonnegative integer, got '${tok}'`);
    return n;
}

function nextNonnegNumber(c: ParseCursor, context: string): number {
    const tok = c.next();
    const n = Number(tok);
    if (!Number.isFinite(n) || n < 0)
        throw new Error(`selector: ${context} must be a nonnegative number, got '${tok}'`);
    return n;
}

// Display name for `type` used in parseSelExpr's own rejection messages and describeSelectorType
// below - 'simpN' reads as "simp N" (N=2 still reads as "triangle", since that's the name every
// existing triangle-specific error message already uses and callers still recognize).
function selectorKindName(type: SelectorType): string {
    if (type === 'node' || type === 'edge' || type === 'quad') return type;
    const n = simpN(type)!;
    return n === 2 ? 'triangle' : `simp ${n}`;
}

// "a node"/"an edge"/"a simp 3"/"a quad" - shared by parseSelectorAsType's own wrong-result-kind
// message below, and by each evaluator's own wrong-kind error message further down.
export function describeSelectorType(type: SelectorType): string {
    const name = selectorKindName(type);
    return `${type === 'edge' ? 'an' : 'a'} ${name}`;
}

// Reads a node/edge/quad/tri/"simp N" kind token (the shape (all ...)/(none ...)/conva/conve's own
// leading token all share) - 'tri' is sugar for simpType(2); 'simp' consumes one more token, an
// integer >= 2, and builds simpType(n). `context` names the production in the thrown error.
function parseSelectorTypeToken(c: ParseCursor, context: string): SelectorType {
    const tok = c.next();
    if (tok === 'node' || tok === 'edge' || tok === 'quad') return tok;
    if (tok === 'tri') return simpType(2);
    if (tok === 'simp') {
        const nTok = c.next();
        const n = Number(nTok);
        if (!Number.isInteger(n) || n < 2)
            throw new Error(`selector: ${context} 'simp' arity must be an integer >= 2, got '${nTok}'`);
        return simpType(n);
    }
    throw new Error(`selector: ${context} kind must be 'node', 'edge', 'simp <n>', 'tri', or 'quad', got '${tok}'`);
}

// True iff `type` is some simp N (of any N) - the general stand-in every place that used to check
// `=== 'tri'` specifically now needs, since a bare 'tri' string no longer exists internally.
export function isSimpType(type: SelectorType): boolean {
    return simpN(type) !== null;
}

// Reads conva/conve's own leading kind token (now the "to"/result kind - see this file's own top
// comment) and parses its operand via the ordinary context-free parseSelExpr(c); the operand's own
// bottom-up-inferred `type` is the "from" kind. Throws if the (from, toTok) pair is the one with no
// defined association (simp <-> quad, of any simp arity); returns the parsed operand directly,
// unwrapped, for a same-kind conversion (a no-op).
function parseConversion(c: ParseCursor, op: 'conva' | 'conve'): Selector {
    const toTok = parseSelectorTypeToken(c, `(${op} ...) result`);
    const a = parseSelExpr(c);
    c.expect(')');
    if ((isSimpType(a.type) && toTok === 'quad') || (a.type === 'quad' && isSimpType(toTok)))
        throw new Error(`selector: (${op} ...) has no association defined between 'simp' and 'quad'`);
    return a.type === toTok ? a : { op, type: toTok, from: a.type, a };
}

// Reads convlt/conveq/convgt/convclt/convceq/convcgt's own leading kind token (the "to"/result
// kind, same as parseConversion above), then the threshold `<num>`, then the operand - unlike
// parseConversion, there's no same-kind-is-a-no-op shortcut (see this file's own top comment on why
// that doesn't generalize to an arbitrary threshold), so every case builds a real node.
function parseConvCmp(c: ParseCursor, op: ConvCmpOp): Selector {
    const toTok = parseSelectorTypeToken(c, `(${op} ...) result`);
    const n = nextNonnegInt(c, `(${op} ...) count`);
    const a = parseSelExpr(c);
    c.expect(')');
    if ((isSimpType(a.type) && toTok === 'quad') || (a.type === 'quad' && isSimpType(toTok)))
        throw new Error(`selector: (${op} ...) has no association defined between 'simp' and 'quad'`);
    return { op, type: toTok, from: a.type, n, a };
}

// Parses one SEL, inferring its own `type` bottom-up rather than being told what to expect (see this
// file's own top comment) - context-free, unlike the old parseSelExpr(c, type). Every case below
// either propagates an operand's own already-parsed `type` unchanged (union/inter/diff/compl/rrmn/
// rrmp/rpkn/rpkp - diff/union/inter also check their operands agree with each other), reads an explicit
// leading token because nothing else could supply the kind (all/none's own kind; conva/conve's own
// "to" kind, via parseConversion above), or is hardcoded to a single always-valid kind (deg: always
// 'node'). `deg`/`more` reject a mismatched kind (deg implicitly, by always being 'node' regardless
// of context; more explicitly, by checking its own operand's inferred `type` after the fact) -
// there's no longer a `type` context to check against up front the way the old top-down version did.
function parseSelExpr(c: ParseCursor): Selector {
    c.expect('(');
    const op = c.next();
    switch (op) {
        case 'union': case 'inter': {
            const items: Selector[] = [];
            while (c.peek() !== ')') items.push(parseSelExpr(c));
            c.expect(')');
            if (items.length === 0)
                throw new Error(
                    `selector: (${op} ...) needs at least one operand - its own kind can't be ` +
                    `inferred bottom-up from zero operands; use (all <kind>)/(none <kind>) directly ` +
                    `for the identity case`);
            const type = items[0].type;
            for (let i = 1; i < items.length; i++)
                if (items[i].type !== type)
                    throw new Error(
                        `selector: (${op} ...) operands must all be the same kind - operand 1 is ` +
                        `${selectorKindName(type)}, operand ${i + 1} is ${selectorKindName(items[i].type)}`);
            return { op, type, items };
        }
        case 'diff': {
            const a = parseSelExpr(c);
            const b = parseSelExpr(c);
            c.expect(')');
            if (a.type !== b.type)
                throw new Error(
                    `selector: (diff ...) operands must be the same kind - got ` +
                    `${selectorKindName(a.type)} and ${selectorKindName(b.type)}`);
            return { op: 'diff', type: a.type, a, b };
        }
        case 'compl': {
            const a = parseSelExpr(c);
            c.expect(')');
            return { op: 'compl', type: a.type, a };
        }
        case 'more': {
            const steps = c.peek() === '(' ? undefined : nextNonnegInt(c, '(more ...) step count');
            const a = parseSelExpr(c);
            c.expect(')');
            if (a.type !== 'node' && a.type !== 'edge')
                throw new Error(`selector: (more ...) requires a node or edge selector, got a ${selectorKindName(a.type)} selector`);
            return steps === undefined ? { op: 'more', type: a.type, a } : { op: 'more', type: a.type, steps, a };
        }
        case 'all': case 'none': {
            const type = parseSelectorTypeToken(c, `(${op} ...)`);
            c.expect(')');
            return { op, type };
        }
        case 'deg': {
            const cmpTok = c.next();
            if (cmpTok !== 'eq' && cmpTok !== 'gt' && cmpTok !== 'lt')
                throw new Error(`selector: (deg ...) comparator must be 'eq', 'gt', or 'lt', got '${cmpTok}'`);
            const n = nextNonnegInt(c, '(deg ...) argument');
            c.expect(')');
            return { op: 'deg', type: 'node', cmp: cmpTok, n };
        }
        case 'conva': case 'conve':
            return parseConversion(c, op);
        case 'convlt': case 'conveq': case 'convgt': case 'convclt': case 'convceq': case 'convcgt':
            return parseConvCmp(c, op);
        case 'rrmn': {
            const count = nextNonnegInt(c, '(rrmn ...) count');
            const a = parseSelExpr(c);
            c.expect(')');
            return { op: 'rrmn', type: a.type, count, a };
        }
        case 'rrmp': {
            const frac = nextNonnegNumber(c, '(rrmp ...) portion');
            const a = parseSelExpr(c);
            c.expect(')');
            return { op: 'rrmp', type: a.type, frac, a };
        }
        case 'rpkn': {
            const count = nextNonnegInt(c, '(rpkn ...) count');
            const a = parseSelExpr(c);
            c.expect(')');
            return { op: 'rpkn', type: a.type, count, a };
        }
        case 'rpkp': {
            const frac = nextNonnegNumber(c, '(rpkp ...) portion');
            const a = parseSelExpr(c);
            c.expect(')');
            return { op: 'rpkp', type: a.type, frac, a };
        }
        default:
            throw new Error(`selector: unknown selector operator '${op}'`);
    }
}

/** Parses `s` as a selector of whichever kind it turns out to be, inferred bottom-up from `s` itself
 * (see this file's own top comment) - throws if `s` doesn't follow the grammar. Unlike
 * parseNodeSelector/parseEdgeSelector/parseTriangleSelector/parseQuadSelector below, doesn't check
 * the result's own kind against anything; used wherever a selector's own kind isn't fixed ahead of
 * the call (e.g. cleg's own mkSel builtin, builtins/shapes.ts). */
export function parseSelector(s: string): Selector {
    const tokens = tokenize(s);
    if (tokens.length === 0) throw new Error('selector: empty input');
    const c = new ParseCursor(tokens);
    const sel = parseSelExpr(c);
    if (!c.atEnd()) throw new Error(`selector: unexpected trailing input starting at '${c.peek()}'`);
    return sel;
}

// Shared by parseNodeSelector/parseEdgeSelector/parseTriangleSelector/parseQuadSelector: parses `s`
// via parseSelector above, then checks the result's own bottom-up-inferred `type` against `want` (the
// mirror image of the old top-down scheme, where `want` was threaded in as parsing context and this
// check was unreachable).
function parseSelectorAsType(s: string, want: SelectorType): Selector {
    const sel = parseSelector(s);
    if (sel.type !== want)
        throw new Error(`selector: expected ${describeSelectorType(want)} selector, got ${describeSelectorType(sel.type)} selector (op '${sel.op}')`);
    return sel;
}

/** Parses `s` as a node selector (see this file's own top comment for the grammar) - throws if `s`
 * doesn't follow the grammar, or parses to a selector of a different kind. */
export function parseNodeSelector(s: string): Selector {
    return parseSelectorAsType(s, 'node');
}

/** Parses `s` as an edge selector (see this file's own top comment for the grammar) - throws if `s`
 * doesn't follow the grammar, or parses to a selector of a different kind. */
export function parseEdgeSelector(s: string): Selector {
    return parseSelectorAsType(s, 'edge');
}

/** Parses `s` as a triangle (simp 2) selector (see this file's own top comment for the grammar) -
 * throws if `s` doesn't follow the grammar, or parses to a selector of a different kind. */
export function parseTriangleSelector(s: string): Selector {
    return parseSelectorAsType(s, simpType(2));
}

/** Parses `s` as a quad selector (see this file's own top comment for the grammar) - throws if `s`
 * doesn't follow the grammar, or parses to a selector of a different kind. */
export function parseQuadSelector(s: string): Selector {
    return parseSelectorAsType(s, 'quad');
}

/** Parses `s` as a simp `n` selector (see this file's own top comment for the grammar) - throws if
 * `s` doesn't follow the grammar, or parses to a selector of a different kind/arity. The general,
 * n-parameterized counterpart of parseTriangleSelector (its own n=2 special case). */
export function parseSimpSelector(n: number, s: string): Selector {
    return parseSelectorAsType(s, simpType(n));
}

// Renders a SelectorType back into its own grammar token(s) - "node"/"edge"/"quad" as-is, or
// "simp N" (two tokens) for a simp type. Always uses the canonical "simp N" spelling, even for
// simp 2 - round-tripping doesn't preserve "tri" sugar, only meaning (the same simp 2 Selector
// results either way).
function formatSelectorType(type: SelectorType): string {
    const n = simpN(type);
    return n === null ? type : `simp ${n}`;
}

/** Formats `sel` back into the S-expression syntax parseNodeSelector()/parseEdgeSelector()/
 * parseTriangleSelector()/parseQuadSelector() accept - the inverse of parsing. */
export function formatSelector(sel: Selector): string {
    switch (sel.op) {
        case 'union': case 'inter': {
            const inner = sel.items.map(formatSelector).join(' ');
            return inner ? `(${sel.op} ${inner})` : `(${sel.op})`;
        }
        case 'diff':
            return `(diff ${formatSelector(sel.a)} ${formatSelector(sel.b)})`;
        case 'compl':
            return `(compl ${formatSelector(sel.a)})`;
        case 'more':
            return sel.steps === undefined
                ? `(more ${formatSelector(sel.a)})` : `(more ${sel.steps} ${formatSelector(sel.a)})`;
        case 'all': case 'none':
            return `(${sel.op} ${formatSelectorType(sel.type)})`;
        case 'deg':
            return `(deg ${sel.cmp} ${sel.n})`;
        case 'conva': case 'conve':
            // sel.type is the "to"/result kind - see this file's own top comment on why that's what
            // the explicit token now names (sel.from, the "to" kind's mirror, is read off sel.a's
            // own type instead, so it doesn't need spelling out here).
            return `(${sel.op} ${formatSelectorType(sel.type)} ${formatSelector(sel.a)})`;
        case 'convlt': case 'conveq': case 'convgt': case 'convclt': case 'convceq': case 'convcgt':
            // Same shape as conva/conve just above, plus the threshold `n` right after the kind token.
            return `(${sel.op} ${formatSelectorType(sel.type)} ${sel.n} ${formatSelector(sel.a)})`;
        case 'rrmn':
            return `(rrmn ${sel.count} ${formatSelector(sel.a)})`;
        case 'rrmp':
            return `(rrmp ${sel.frac} ${formatSelector(sel.a)})`;
        case 'rpkn':
            return `(rpkn ${sel.count} ${formatSelector(sel.a)})`;
        case 'rpkp':
            return `(rpkp ${sel.frac} ${formatSelector(sel.a)})`;
        case 'raw':
            // No grammar production exists for embedding an already-materialized SelectedVals as
            // text (unlike every other op, which is built from other Selectors/literals this
            // grammar can already express) - a 'raw' Selector can only be built/consumed
            // programmatically, never round-tripped through source text.
            throw new Error(`selector: 'raw' has no text representation`);
    }
}
