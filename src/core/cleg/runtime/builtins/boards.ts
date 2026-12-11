import { BoardArgType, type BoardArgEntry, numArg, csvArg, parseBoardArgToken, type BoardConfig } from '../types.js';
import { type ClegType, type ClegValue, typeToString, clegValueType } from '../clegBase.js';
import { PrescribedBoardMap, PrescribedBoard, PrescribedBoardFns } from '../boards/registry.js';
import { fixedSignature, STRING_TYPE, NUMBER_TYPE, EGR_TYPE, type BuiltinFunction } from './types.js';
import { stringBoard } from '../boards/grids.js';
import { rasterizeString, getFont } from '../glyphRaster.js';
import { product } from '../boards/transforms.js';

export const boardBuiltins: Record<string, BuiltinFunction> = Object.create(null);

function argTypeToClegType(t: BoardArgType): ClegType {
    switch (t) {
        case BoardArgType.Number: return { kind: 'number' };
        case BoardArgType.CommaSeparatedNumbers: return { kind: 'array', elem: { kind: 'number' } };
        case BoardArgType.ZeroOneList: return { kind: 'string' };
    }
}

function valueToBoardArgEntry(argType: BoardArgType, val: ClegValue): BoardArgEntry {
    switch (argType) {
        case BoardArgType.Number:
            if (val.kind !== 'number') throw new Error(`cleg: expected a number argument, got ${typeToString(clegValueType(val))}`);
            return numArg(val.value);
        case BoardArgType.CommaSeparatedNumbers:
            if (val.kind !== 'array' || val.elem.kind !== 'number')
                throw new Error(`cleg: expected a number[] argument, got ${typeToString(clegValueType(val))}`);
            return csvArg(val.value.map(v => (v as { kind: 'number'; value: number }).value));
        case BoardArgType.ZeroOneList:
            if (val.kind !== 'string') throw new Error(`cleg: expected a string argument, got ${typeToString(clegValueType(val))}`);
            // Reuses types.ts's own ZeroOneList validation (rejects anything but a string of
            // 0/1 characters) rather than re-implementing it here.
            return parseBoardArgToken(BoardArgType.ZeroOneList, val.value);
    }
}

// Register every declared constructor under its Cleg name.
for (const [pbKey, [argTypes, clegName]] of
    Object.entries(PrescribedBoardMap) as [string, [BoardArgType[], string, string, string]][]) {
    const pb = Number(pbKey) as PrescribedBoard;
    boardBuiltins[clegName] = {
        checkCall: fixedSignature(argTypes.map(argTypeToClegType), { kind: 'egr' }),
        call: (args: ClegValue[]): ClegValue =>
            ({ kind: 'egr', value: PrescribedBoardFns[pb](...argTypes.map((t, i) => valueToBoardArgEntry(t, args[i]))) }),
    };
}

// `strB(str, fontName, hScale, vScale)`: mirrors boards/grids.ts's stringBoard() - a genuine
// board constructor, but hand-registered here (rather than folded into the PrescribedBoardMap loop
// above) since its own `str`/`fontName` arguments are arbitrary strings, a shape BoardArgType has no
// case for (Number/CommaSeparatedNumbers/ZeroOneList only).
boardBuiltins.strB = {
    checkCall: fixedSignature([STRING_TYPE, STRING_TYPE, NUMBER_TYPE, NUMBER_TYPE], EGR_TYPE),
    call: ([str, fontName, hScale, vScale]) => ({
        kind: 'egr',
        value: stringBoard(
            (str as { value: string }).value,
            (fontName as { value: string }).value,
            (hScale as { value: number }).value,
            (vScale as { value: number }).value,
        ),
    }),
};

const BOOL_TYPE: ClegType = { kind: 'bool' };
const BOOL_ROW_TYPE: ClegType = { kind: 'array', elem: BOOL_TYPE };
const BOOL_GRID_TYPE: ClegType = { kind: 'array', elem: BOOL_ROW_TYPE };

// `rasterizeString(str, fontName, hScale, vScale)`: mirrors glyphRaster.ts's
// rasterizeString() - the same rendering strB/stringBoard build a board from, but returned directly
// as a bool[][] bitmap (`grid[row][col]`, row 0 at the top - see rasterizeString's own doc comment)
// rather than turned into a board, so a cleg program can inspect/combine it itself before deciding
// what (if anything) to build from it.
boardBuiltins.rasterizeString = {
    checkCall: fixedSignature([STRING_TYPE, STRING_TYPE, NUMBER_TYPE, NUMBER_TYPE], BOOL_GRID_TYPE),
    call: ([str, fontName, hScale, vScale]) => {
        const bitmap = rasterizeString(
            getFont((fontName as { value: string }).value),
            (str as { value: string }).value,
            (hScale as { value: number }).value,
            (vScale as { value: number }).value,
        );
        return {
            kind: 'array', elem: BOOL_ROW_TYPE,
            value: bitmap.map((row): ClegValue => ({
                kind: 'array', elem: BOOL_TYPE,
                value: row.map((b): ClegValue => ({ kind: 'bool', value: b })),
            })),
        };
    },
};

// `prod(a, b)`: the graph (tensor) product of two boards - boards/transforms.ts's own product(),
// fixed-signature (egr, egr) -> egr like mkEdge/mkTri/mkQuad above.
boardBuiltins.prod = {
    checkCall: fixedSignature([EGR_TYPE, EGR_TYPE], { kind: 'egr' }),
    call: ([a, b]) => ({
        kind: 'egr',
        value: product((a as { value: BoardConfig }).value, (b as { value: BoardConfig }).value),
    }),
};
