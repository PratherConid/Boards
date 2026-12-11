import type { BuiltinFunction } from './types.js';
import { boardBuiltins } from './boards.js';
import { collectionBuiltins } from './collections.js';
import { mathBuiltins } from './math.js';
import { shapeBuiltins } from './shapes.js';
import { modifierBuiltins } from './modifiers.js';
import { productBuiltins } from './products.js';
import { latticeBuiltins } from './lattice.js';

export const BUILTIN_FUNCTIONS: Record<string, BuiltinFunction> = Object.assign(
    Object.create(null),
    boardBuiltins,
    collectionBuiltins,
    mathBuiltins,
    shapeBuiltins,
    modifierBuiltins,
    productBuiltins,
    latticeBuiltins,
);
