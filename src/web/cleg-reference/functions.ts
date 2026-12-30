import type { ReferencePage } from "../reference.js";

const products: ReferencePage = {
  title: "Product examples",
  summary: "Build a cylinder, a hollow box or a grid with a missing row.",
  groups: [
    {
      title: "Wrap one axis",
      note: "Each point on the line gets its own ring of eight nodes. Matching nodes on adjacent rings connect, forming a cylinder.",
      example: "prod(lineB(5), regpolyB(8));",
    },
    {
      title: "Keep the shell of a box",
      note: "A tuple lies on the surface if at least one of its three coordinates is an endpoint. Each psBase tests one line of the product.",
      example: `egr side = lineB(5);
sel ends = mkSel("(deg eq 1)");
psel shell = psUnion([
  psBase(0, ends), psBase(1, ends), psBase(2, ends)
]);
multiProd([side, side, side], shell);`,
    },
    {
      title: "Remove one row",
      note: "Each line has five nodes numbered 0 to 4. Remove every pair whose second coordinate is 2.",
      example: `psel middle = psBase(1, {2});
multiProd([lineB(5), lineB(5)], psDiff(psAll(), middle));`,
    },
  ],
};

export const functions: ReferencePage = {
  title: "Built-in functions",
  summary: "Math, sets and graph products.",
  intro: "Functions can supply arguments to a board constructor or operate on a board. This program picks a width from 7 to 13 and builds a square grid.",
  example: "number w = randInt(7, 13);\nrectB(w, w);",
  groups: [
    {
      title: "Numbers",
      entries: [
        ["abs(x)", "Absolute value."],
        ["sqrt(x)", "Square root of a nonnegative number."],
        ["trunc(x)", "Round toward zero by dropping the fractional part."],
        ["round(x)", "Round to the nearest integer, breaking ties toward positive infinity. For example, round(-1.5) gives −1."],
        ["pow(a, b)", "Raise a to the power b."],
        ["sin(x), cos(x), tan(x)", "Sine, cosine and tangent of x in radians."],
        ["cot(x), sec(x), csc(x)", "Cotangent, secant and cosecant of x in radians."],
        ["min(a, …), min(array)\nmax(a, …), max(array)", "The smallest or largest of one or more numbers. You can also pass a nonempty number array."],
      ],
    },
    {
      title: "Arrays, sets and text",
      note: "Write an array as [1, 2, 3] and a set as {1, 2, 3}. A set holds values of one type from number, string, bool, edge, simp or quad.",
      entries: [
        ["range(stop)\nrange(start, stop)\nrange(start, stop, step)", "Build an integer array up to but excluding stop. The default start is 0 and the default step is 1. A negative step counts down. Zero is invalid."],
        ["nil(type)", "Create an empty array with a known element type. For example, nil(number) gives an empty number[]."],
        ["len(items)", "Count the elements of an array or set."],
        ["has(items, value)", "Test membership in an array or set. The element type must be valid for sets."],
        ["toSet(array)", "Drop duplicates to make a set. Use toSet(nil(number)) for an empty set of numbers."],
        ["rasterizeString(text, font, hScale, vScale)", "Return the bool[][] bitmap used by strB. Index by row, then column, starting at the top left. See Prescribed boards for the available fonts."],
      ],
    },
    {
      title: "Random choices",
      note: "A new game draws a fresh seed. Within a given program and seed, the same choices reproduce the board. Sampling is uniform without replacement and stops at the size of the set.",
      entries: [
        ["randInt(a, b)", "Draw an integer between a and b, including both endpoints. Use integer bounds with a ≤ b."],
        ["randReal(a, b)", "Draw a real number uniformly between a and b. Use finite bounds with a ≤ b."],
        ["randRmN(set, n)", "Remove n random elements. Use a nonnegative integer."],
        ["randRmP(set, p)", "Remove a random fraction p of the set, rounding the count down."],
        ["randTakeN(set, n)", "Keep n random elements. Use a nonnegative integer."],
        ["randTakeP(set, p)", "Keep a random fraction p of the set, rounding the count down."],
      ],
    },
    {
      title: "Graph objects",
      note: "Number the nodes from zero. These functions describe objects by their node indices. They leave the board unchanged.",
      entries: [
        ["mkEdge(a, b)", "An undirected edge between two nodes."],
        ["mkTri(a, b, c)", "A triangle, equivalent to mkSimp(a, b, c)."],
        ["mkSimp(a, b, c, …)", "A simplex on three or more nodes. Its dimension is the number of nodes minus one."],
        ["mkQuad(a, b, c, d)", "A quad with corners supplied in cycle order."],
      ],
    },
    {
      title: "Selectors",
      note: "For X, pass a selector string, a selector value or a set of node indices, edges, simplices or quads. The select functions evaluate it immediately on the given board.",
      entries: [
        ["mkSel(textOrSet)", "Make a reusable sel from a selector string or a set. A simplex set must have a single dimension."],
        ["mkLRS(shape, sel?)", "Build one lrs for localReplace. See Local replacement selectors for valid shape names."],
        ["mkFormSel(pattern, sel?)", "Build one formsel for form. See Form selectors for valid patterns."],
        ["selectNode(X, board)", "Return the selected node indices as a number{} set."],
        ["selectEdge(X, board)", "Return the selected edges as edge{}."],
        ["selectTriangle(X, board)", "Return the selected triangles as simp{}."],
        ["selectSimp(X, board)", "Return a simp{} set of simplices of the dimension specified by X."],
        ["selectQuad(X, board)", "Return the selected four-edge cycles as quad{}."],
      ],
    },
    {
      title: "Graph products",
      note: "Each product node is a tuple with one node from each board. An edge changes one coordinate along an edge of its board and leaves all other coordinates fixed.",
      entries: [
        ["prod(a, b)", "The Cartesian product of two boards. For example, prod(lineB(3), lineB(4)) builds a rectangular grid."],
        ["multiProd([boards…], filter)", "Take the Cartesian product of one or more boards, keeping the subgraph selected by filter. The filter has type psel."],
        ["psAll()", "Keep the full product."],
        ["psBase(i, X)", "Restrict board i, counting from 0. A node selector keeps all edges between selected nodes. An edge selector keeps just its edges and their endpoints."],
        ["psBaseNE(i, nodes, edges)", "Keep the selected edges of board i and their endpoints, plus any nodes selected separately, even isolated ones."],
        ["psUnion([filters…])", "Keep nodes and edges selected by any filter. With nil(psel) the result is empty."],
        ["psInter([filters…])", "Keep nodes and edges common to all filters. With nil(psel) the result is the full product."],
        ["psDiff(a, b)", "Remove nodes selected by b from a, along with their incident edges."],
      ],
    },
  ],
  children: [products],
};
