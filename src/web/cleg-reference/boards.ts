import { clegFontNames } from "../../core/cleg/font-names.js";
import type { ReferencePage } from "../reference.js";

const lattices: ReferencePage = {
  title: "Custom lattice examples",
  summary: "Filter points, restrict grid edges or supply your own neighbors.",
  intro: "subHcublatB visits the integer points inside one [low, high] interval per axis. The endpoints are inclusive. Callbacks see the original coordinates. The final board is centered on the bounding box of its surviving nodes.",
  groups: [
    {
      title: "Keep a diamond of points",
      note: "The first function returns true for each point to keep. The default grid connects points one unit apart along one axis.",
      example: `bool keep(number[] p) {
  return abs(p[0]) + abs(p[1]) <= 3;
}
subHcublatB([[-3, 3], [-3, 3]], keep);`,
    },
    {
      title: "Filter the usual grid edges",
      note: "The edge function receives two adjacent points. This example keeps edges within each half of a grid and a single crossing at row 1.",
      example: `bool keep(number[] p) { return true; }
bool edgeAllowed(number[] a, number[] b) {
  return (a[0] < 3) == (b[0] < 3) || a[1] == 1;
}
subHcublatB([[0, 5], [0, 2]], keep, edgeAllowed);`,
    },
    {
      title: "Supply new edges",
      note: "The neighbor function receives one point and replaces grid adjacency. Return absolute coordinates. Each link works in both directions. Points outside the board or rejected by keep are ignored.",
      example: `bool keep(number[] p) { return true; }
number[][] neighbors(number[] p) {
  number x = p[0];
  number y = p[1];
  return [[x + 1, y], [x, y + 1], [x + 1, y + 1]];
}
subHcublatB([[0, 4], [0, 4]], keep, neighbors);`,
    },
  ],
};

export const boards: ReferencePage = {
  title: "Prescribed boards",
  summary: "Grids, solids, fractals and text.",
  intro: "A constructor returns an embedded graph (egr). Grid sizes count nodes along each axis. For hexagonal boards, radius d counts rings around the center.",
  groups: [
    {
      title: "Grids and tilings",
      entries: [
        ["lineB(w)", "A line of w nodes."],
        ["rectB(w, h)", "A rectangular grid with w columns and h rows. Each node connects to its horizontal and vertical neighbors."],
        ["rectdB(w, h, m)", "Add both diagonals to each grid cell whose column and row are multiples of m, counting from zero. Use m = 1 for every cell."],
        ["torusB(w, h)", "A rectangular grid that wraps across both pairs of opposite sides."],
        ["cublatB(w, h, d)", "A three-dimensional grid of width w, height h and depth d."],
        ["hcubB(meshDim, [w, h, …])", "Keep nodes with at most meshDim coordinates strictly inside their axis bounds. For a cube, 1 keeps the frame, 2 the surface and 3 the full grid."],
        ["triB(w)", "A triangle on a triangular lattice with w nodes along each side."],
        ["trihexB(d)", "A hexagon of triangular lattice points with d rings around one node. trihexB(5) has six nodes per side and 91 in total."],
        ["hexGridB(w, h)", "A parallelogram of w by h nodes on the triangular lattice. Interior nodes have six neighbors."],
        ["hexB(d)", "A honeycomb with d layers of hexagons around one hexagon. Nodes lie at tile corners."],
        ["hexdelB(d)", "A tiling of hexagons joined by triangles with d layers around the central hexagon."],
        ["snubsqB(w, h)", "A patch of the snub square tiling with w by h rotated squares joined by triangles."],
        ["twsqB(w, h, g)", "Arrange w by h tilted square grids of g by g nodes each. An edge joins the nearest corners of neighboring grids."],
        ["gtsqB(w, h, g)", "Like twsqB, with neighboring grids sharing a corner node."],
      ],
    },
    {
      title: "Graphs, polygons and solids",
      entries: [
        ["starB(n)", "One center node connected to n outer nodes."],
        ["regpolyB(n)", "A cycle of n unit edges arranged as a regular polygon. Use n ≥ 3."],
        ["apB(n)", "An antiprism with two regular n-gons joined by a band of 2n triangles."],
        ["tetraB()", "A regular tetrahedron. Each of its four vertices connects to the other three."],
        ["octaB()", "A regular octahedron with 6 vertices and 8 triangular faces."],
        ["dodecaB()", "A regular dodecahedron with 20 vertices and 12 pentagonal faces."],
        ["icosaB()", "A regular icosahedron with 12 vertices and 20 triangular faces."],
        ["diamondCubicB(w)", "A tetrahedral patch of the diamond lattice. Each interior node has four neighbors."],
        ["simplexB(meshDim, dim, w)", "A regular dim-dimensional simplex with w nodes per side. Include faces up to dimension meshDim. For a tetrahedral surface use simplexB(2, 3, 5)."],
        ["orthoB(n)", "An n-dimensional cross-polytope with 2n vertices. Each vertex connects to all except itself and its opposite."],
        ["reg24CellB()", "A regular 4D polytope with 24 vertices and 24 octahedral cells."],
        ["reg120CellB()", "A regular 4D polytope with 600 vertices and 120 dodecahedral cells."],
        ["reg600CellB()", "A regular 4D polytope with 120 vertices and 600 tetrahedral cells."],
      ],
    },
    {
      title: "Fractals",
      note: "Order n starts at 1 for the base shape. Each further step replaces it with smaller copies.",
      entries: [
        ["sierB(dim, n)", "A Sierpiński simplex. Choose dimension 2 for a triangular gasket or 3 for a tetrahedral one."],
        ["dodflakeB(n)", "A dodecahedron flake."],
        ["icoflakeB(n)", "An icosahedron flake."],
        ["octaflakeB(n)", "An octahedron flake."],
        ["polyflakeB(sides, n)", "A flake built from regular polygons with the given number of sides."],
        ["cpolyflakeB(sides, n)", "For even polygons with more than four sides, add a central copy at each step."],
        ["cpentflakeB(n)", "A pentagon flake with a reversed central pentagon at each step."],
        ["mengerB(n, dim, indicator)", 'Split each axis into thirds. Digit k of the binary string, starting at 0, keeps (1) or drops (0) copies off center in exactly k axes. Use dim + 1 digits. Try mengerB(3, 3, "0011") for a Menger sponge.'],
      ],
    },
    {
      title: "Text and custom lattices",
      note: "Available fonts include " + clegFontNames.join(", ") + ".",
      entries: [
        ["strB(text, font, hScale, vScale)", 'Keep the grid nodes covered by the text. The scales specify horizontal and vertical cells per em. Try strB("GO", "OpenSans-Bold", 12, 12).'],
        ["subHcublatB(bounds, keep)", "Test integer lattice points with keep(point) and connect surviving grid neighbors."],
        ["subHcublatB(bounds, keep, edgeAllowed)", "Also require edgeAllowed(a, b) to accept each grid edge."],
        ["subHcublatB(bounds, keep, neighbors)", "Use the list of points returned by neighbors(point) to define all connections."],
      ],
    },
  ],
  children: [lattices],
};
