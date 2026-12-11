import { BoardArgType, boardArgNumber, boardArgList, type BoardArgEntry, type BoardConfig } from '../types.js';
import { checkBoardSize, latticeSize } from '../limits.js';
import { fromGrid } from './config.js';
import { rectangularBoard as rectangularGrid, hexBoard as hexGrid } from '../../../topologies.js';
import {
    linearBoard, rectangularBoard, rectangularDiagonalBoard, cubeLatticeBoard, hypercuboidBoard,
} from './grids.js';
import { triangularBoard, regularPolygonBoard, starBoard, sierpinskiSimplex, simplexBoard } from './simplexes.js';
import {
    tetrahedronBoard, octahedronBoard, orthoplexBoard, reg24CellBoard, reg120CellBoard, reg600CellBoard,
    antiprismBoard, diamondCubicBoard,
} from './polytopes.js';
import {
    dodecahedronBoard, icosahedronBoard, dodecahedronFlake, icosahedronFlake, octahedronFlake,
    regularPolygonFlake, centralRegularPolygonFlake, centralPentagonFlake, mengerSpongeFlake,
} from './flakes.js';
import {
    triangularHexBoard, hexBoard, trihexBoard, snubSquareBoard, twistedSquareBoard, glueTwistedSquareBoard,
} from './lattices.js';

export enum PrescribedBoard {
    linearBoard,
    rectangularBoard,
    rectangularDiagonalBoard,
    cubeLatticeBoard,
    hypercuboidBoard,
    triangularBoard,
    regularPolygonBoard,
    tetrahedronBoard,
    dodecahedronBoard,
    icosahedronBoard,
    triangularHexBoard,
    hexBoard,
    trihexBoard,
    snubSquareBoard,
    twistedSquareBoard,
    glueTwistedSquareBoard,
    starBoard,
    octahedronBoard,
    sierpinskiSimplex,
    simplexBoard,
    orthoplexBoard,
    reg24CellBoard,
    reg120CellBoard,
    reg600CellBoard,
    dodecahedronFlake,
    icosahedronFlake,
    octahedronFlake,
    regularPolygonFlake,
    centralRegularPolygonFlake,
    centralPentagonFlake,
    mengerSpongeFlake,
    antiprismBoard,
    diamondCubicBoard,
    toroidalGrid,
    hexagonalGrid,
}

// k Number-typed args in a row - shorthand for PrescribedBoardMap's common case below (every board
// type except hypercuboidBoard, whose own trailing arg is CommaSeparatedNumbers - see its entry).
const nums = (k: number): BoardArgType[] => new Array(k).fill(BoardArgType.Number);

// Each entry defines the argument types, Cleg name, signature and description.
export const PrescribedBoardMap: Record<PrescribedBoard, [BoardArgType[], string, string, string]> = {
    [PrescribedBoard.toroidalGrid]: [nums(2), "torusB", "(w, h)", "Rectangular grid joined at opposite edges"],
    [PrescribedBoard.hexagonalGrid]: [nums(2), "hexGridB", "(w, h)", "Rhombus grid with six neighbors per interior vertex"],
    [PrescribedBoard.linearBoard]:
        [nums(1), "lineB", "(w)", "A simple line of w nodes"],
    [PrescribedBoard.rectangularBoard]:
        [nums(2), "rectB", "(w, h)", "Rectangular board"],
    [PrescribedBoard.rectangularDiagonalBoard]:
        [nums(3), "rectdB", "(w, h, m)", "Rectangular + diagonal connections every m squares"],
    [PrescribedBoard.cubeLatticeBoard]:
        [nums(3), "cublatB", "(w, h, d)", "Cubical board"],
    [PrescribedBoard.hypercuboidBoard]:
        [[BoardArgType.Number, BoardArgType.CommaSeparatedNumbers], "hcubB", "(meshdim, [w, h, ...])",
            "Hypercuboidal board (meshdim-skeleton: max interior coords a surviving node may have, "
            + "then a comma-separated list of dimension sizes)"],
    [PrescribedBoard.triangularBoard]:
        [nums(1), "triB", "(w)", "Triangular board of side w"],
    [PrescribedBoard.regularPolygonBoard]:
        [nums(1), "regpolyB", "(n)", "Regular polygon with n unit-length edges"],
    [PrescribedBoard.tetrahedronBoard]:
        [nums(0), "tetraB", "()", "Regular tetrahedron (4 vertices, all mutually adjacent, unit-length edges)"],
    [PrescribedBoard.dodecahedronBoard]:
        [nums(0), "dodecaB", "()", "Regular dodecahedron (20 vertices, 12 pentagonal faces, unit-length edges)"],
    [PrescribedBoard.icosahedronBoard]:
        [nums(0), "icosaB", "()", "Regular icosahedron (12 vertices, 20 triangular faces, unit-length edges)"],
    [PrescribedBoard.triangularHexBoard]:
        [nums(1), "trihexB", "(d)",
            "Triangular-lattice board in a hexagon shape, with d layers of triangles around the center"],
    [PrescribedBoard.hexBoard]:
        [nums(1), "hexB", "(d)", "Hexagon-tiled board with d layers of hexagons around a center hexagon"],
    [PrescribedBoard.trihexBoard]:
        [nums(1), "hexdelB", "(d)",
            "Trihexagonal (hexdel) board, d layers of hexagons connected by triangles around a center hexagon"],
    [PrescribedBoard.snubSquareBoard]:
        [nums(2), "snubsqB", "(w, h)", "Snub square board"],
    [PrescribedBoard.twistedSquareBoard]:
        [nums(3), "twsqB", "(w, h, g)", "Twisted-square board (g\xD7g squares)"],
    [PrescribedBoard.glueTwistedSquareBoard]:
        [nums(3), "gtsqB", "(w, h, g)", "Glued-twisted-square board (g\xD7g squares)"],
    [PrescribedBoard.starBoard]:
        [nums(1), "starB", "(n)", "Star graph: 1 center node connected to n outer nodes"],
    [PrescribedBoard.octahedronBoard]:
        [nums(0), "octaB", "()", "Regular octahedron (6 vertices, 8 triangular faces, unit-length edges)"],
    [PrescribedBoard.sierpinskiSimplex]:
        [nums(2), "sierB", "(dim, n)", "Sierpinski dim-simplex (gasket) of order n"],
    [PrescribedBoard.simplexBoard]:
        [nums(3), "simplexB", "(meshdim, dim, w)",
            "Simplex board (meshdim-skeleton of a regular dim-simplex, side length w)"],
    [PrescribedBoard.orthoplexBoard]:
        [nums(1), "orthoB", "(n)", "n-dimensional orthoplex (cross-polytope), unit-length edges"],
    [PrescribedBoard.reg24CellBoard]:
        [nums(0), "reg24CellB", "()",
            "Regular 24-cell (24 vertices, 96 triangular faces, unit-length edges)"],
    [PrescribedBoard.reg120CellBoard]:
        [nums(0), "reg120CellB", "()",
            "Regular 120-cell (600 vertices, 720 pentagonal faces, unit-length edges)"],
    [PrescribedBoard.reg600CellBoard]:
        [nums(0), "reg600CellB", "()",
            "Regular 600-cell (120 vertices, 1200 triangular faces, unit-length edges)"],
    [PrescribedBoard.dodecahedronFlake]:
        [nums(1), "dodflakeB", "(n)", "Dodecahedron flake fractal of order n (n=1 is the plain dodecahedron)"],
    [PrescribedBoard.icosahedronFlake]:
        [nums(1), "icoflakeB", "(n)", "Icosahedron flake fractal of order n (n=1 is the plain icosahedron)"],
    [PrescribedBoard.octahedronFlake]:
        [nums(1), "octaflakeB", "(n)", "Octahedron flake fractal of order n (n=1 is the plain octahedron)"],
    [PrescribedBoard.regularPolygonFlake]:
        [nums(2), "polyflakeB", "(sides, n)",
            "Regular polygon flake fractal of order n (n=1 is the plain sides-gon)"],
    [PrescribedBoard.centralRegularPolygonFlake]:
        [nums(2), "cpolyflakeB", "(sides, n)",
            "Regular polygon flake with a central copy at every level (sides must be even, &gt; 4)"],
    [PrescribedBoard.centralPentagonFlake]:
        [nums(1), "cpentflakeB", "(n)",
            "Pentagon flake with an opposite-orientation central copy at every level (n=1 is the plain pentagon)"],
    [PrescribedBoard.mengerSpongeFlake]:
        [[BoardArgType.Number, BoardArgType.Number, BoardArgType.ZeroOneList], "mengerB",
            '(order, dim, "indicator")',
            "Menger-sponge-family flake fractal (dim=1 Cantor set, dim=2 Sierpinski carpet, dim=3 Menger "
            + "sponge, ...) of the given order; indicator is a dim+1-length 0/1 string, e.g. \"0011\" at "
            + "dim=3 for the classical Menger sponge"],
    [PrescribedBoard.antiprismBoard]:
        [nums(1), "apB", "(n)", "Uniform n-gonal antiprism (2 n-gons + 2n triangles), unit-length edges"],
    [PrescribedBoard.diamondCubicBoard]:
        [nums(1), "diamondCubicB", "(w)",
            "Diamond cubic board (uniform tetrahedral 4-coordination), overall shaped like a "
            + "side-length-w regular tetrahedron"],
};

// Shorthand for PrescribedBoardFns below: `num`/`list` pull a positional BoardArgEntry's own
// number/number[] back out (see boardArgNumber()/boardArgList()'s own doc comments) - every entry
// here reads exactly one BoardArgEntry per positional arg, never a flattened/resliced array.
const num = boardArgNumber, list = boardArgList;

export const PrescribedBoardFns: Record<PrescribedBoard, (...args: BoardArgEntry[]) => BoardConfig> = {
    [PrescribedBoard.toroidalGrid]: (...a) => {
        const w = num(a[0]), h = num(a[1]);
        checkBoardSize(latticeSize([w, h]));
        return fromGrid(rectangularGrid(w, h, { wrapX: true, wrapY: true }));
    },
    [PrescribedBoard.hexagonalGrid]: (...a) => {
        const w = num(a[0]), h = num(a[1]);
        checkBoardSize(latticeSize([w, h]));
        return fromGrid(hexGrid(w, h));
    },
    [PrescribedBoard.linearBoard]:               (...a) => linearBoard(num(a[0])),
    [PrescribedBoard.rectangularBoard]:         (...a) => rectangularBoard(num(a[0]), num(a[1])),
    [PrescribedBoard.rectangularDiagonalBoard]: (...a) => rectangularDiagonalBoard(num(a[0]), num(a[1]), num(a[2])),
    [PrescribedBoard.cubeLatticeBoard]:         (...a) => cubeLatticeBoard(num(a[0]), num(a[1]), num(a[2])),
    [PrescribedBoard.hypercuboidBoard]:         (...a) => hypercuboidBoard(num(a[0]), list(a[1])),
    [PrescribedBoard.triangularBoard]:          (...a) => triangularBoard(num(a[0])),
    [PrescribedBoard.regularPolygonBoard]:      (...a) => regularPolygonBoard(num(a[0])),
    [PrescribedBoard.tetrahedronBoard]:         () => tetrahedronBoard(),
    [PrescribedBoard.dodecahedronBoard]:        () => dodecahedronBoard(),
    [PrescribedBoard.icosahedronBoard]:         () => icosahedronBoard(),
    [PrescribedBoard.triangularHexBoard]:       (...a) => triangularHexBoard(num(a[0])),
    [PrescribedBoard.hexBoard]:                 (...a) => hexBoard(num(a[0])),
    [PrescribedBoard.trihexBoard]:               (...a) => trihexBoard(num(a[0])),
    [PrescribedBoard.snubSquareBoard]:          (...a) => snubSquareBoard(num(a[0]), num(a[1])),
    [PrescribedBoard.twistedSquareBoard]:       (...a) => twistedSquareBoard(num(a[0]), num(a[1]), num(a[2])),
    [PrescribedBoard.glueTwistedSquareBoard]:   (...a) => glueTwistedSquareBoard(num(a[0]), num(a[1]), num(a[2])),
    [PrescribedBoard.starBoard]:                 (...a) => starBoard(num(a[0])),
    [PrescribedBoard.octahedronBoard]:          () => octahedronBoard(),
    [PrescribedBoard.sierpinskiSimplex]:        (...a) => sierpinskiSimplex(num(a[0]), num(a[1])),
    [PrescribedBoard.simplexBoard]:             (...a) => simplexBoard(num(a[0]), num(a[1]), num(a[2])),
    [PrescribedBoard.orthoplexBoard]:           (...a) => orthoplexBoard(num(a[0])),
    [PrescribedBoard.reg24CellBoard]:           () => reg24CellBoard(),
    [PrescribedBoard.reg120CellBoard]:          () => reg120CellBoard(),
    [PrescribedBoard.reg600CellBoard]:          () => reg600CellBoard(),
    [PrescribedBoard.dodecahedronFlake]:        (...a) => dodecahedronFlake(num(a[0])),
    [PrescribedBoard.icosahedronFlake]:         (...a) => icosahedronFlake(num(a[0])),
    [PrescribedBoard.octahedronFlake]:          (...a) => octahedronFlake(num(a[0])),
    [PrescribedBoard.regularPolygonFlake]:      (...a) => regularPolygonFlake(num(a[0]), num(a[1])),
    [PrescribedBoard.centralRegularPolygonFlake]: (...a) => centralRegularPolygonFlake(num(a[0]), num(a[1])),
    [PrescribedBoard.centralPentagonFlake]:     (...a) => centralPentagonFlake(num(a[0])),
    [PrescribedBoard.mengerSpongeFlake]:        (...a) => mengerSpongeFlake(num(a[0]), num(a[1]), list(a[2])),
    [PrescribedBoard.antiprismBoard]:           (...a) => antiprismBoard(num(a[0])),
    [PrescribedBoard.diamondCubicBoard]:        (...a) => diamondCubicBoard(num(a[0])),
};
