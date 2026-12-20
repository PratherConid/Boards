import type { ReferencePage } from "../reference.js";

export const modifiers: ReferencePage = {
  title: "Board modifiers",
  summary: "Change nodes, edges or faces.",
  intro: "A modifier describes a change. Pass it to modify to build a new board. A trailing ? marks an optional argument. Omit sel to select all matching faces.",
  example: "modify([rectify(), scale(0.5)], rectB(9, 9));",
  groups: [
    {
      title: "Nodes and edges",
      entries: [
        ["modify([mods…], board)", "Apply the modifiers from left to right. Each step acts on the result of the previous one."],
        ["rectify()", "Replace each edge with a node at its midpoint. Around each original vertex, connect midpoints according to the convex hull of the incident edge directions."],
        ["truncate()", "Cut off each vertex. Put two connected nodes on each original edge and join the nearby nodes around each vertex as in rectify. The cut distance adapts to the local geometry."],
        ["edgeSplit(n)", "Divide every edge into n equal segments, adding n − 1 nodes. Use a positive integer."],
        ["mergeClose(dist)", "Merge nodes less than dist apart, including chains of close pairs. Each merged node sits at the group’s average position."],
        ["globalCentralize()", "Add one node at the average position of all nodes and connect it to every existing node."],
        ["scale(factor)", "Multiply every coordinate by factor. The connections stay the same."],
        ["nis(sel)", 'Keep the selected nodes and every edge between them. For a grid boundary, try nis("(deg lt 4)").'],
        ["eis(sel)", "Keep the selected edges and their endpoints. Drop nodes with no selected edge."],
      ],
    },
    {
      title: "Fill faces with grids",
      note: "Width w counts nodes along a side. Selected faces share the new nodes along common sides. Width 1 collapses each selected face to a point.",
      entries: [
        ["triangleForm(w, sel?)", "Replace each selected triangle with a triangular grid. The three original corners must be mutually adjacent."],
        ["quadForm(w, sel?)", "Replace each selected four-edge cycle without diagonals with a w by w square grid."],
        ["quadDiagForm(w, sel?)", "Add a node in the center of each small square. Connect each center to its four corners and omit the horizontal and vertical grid edges."],
        ["quadKnightForm(w, sel?)", "Connect grid nodes a knight’s move apart, two steps along one axis and one along the other."],
        ["quadBishopForm(w, sel?)", "Connect only immediate diagonal neighbors."],
        ["form(w, [forms…])", "Apply several mkFormSel values together. Triangles and quads then share the same grid nodes along their common sides."],
      ],
    },
    {
      title: "Replace faces locally",
      note: "Centralize keeps the original edges. Centering removes them. Each center connects to all corners of its face.",
      entries: [
        ["quadCentralize(sel?)", "Add a center to every selected quad and keep its four sides."],
        ["quadCentering(sel?)", "Add a center to every selected quad and remove its four sides."],
        ["quadOctarize(sel?)", "Turn each selected quad into an octahedron with two apex nodes along a new axis."],
        ["simpCentralize(n, sel?)", "Add a center to each selected n-simplex and keep its edges. An n-simplex has n + 1 mutually adjacent nodes."],
        ["simpCentering(n, sel?)", "Add a center to each selected n-simplex and remove its edges."],
        ["triCentralize(sel?)", "Shorthand for simpCentralize(2, sel)."],
        ["triCentering(sel?)", "Shorthand for simpCentering(2, sel)."],
        ["localReplace([parts…])", "Apply several mkLRS values to faces of the same input board. Each face gets its own new nodes."],
      ],
    },
  ],
};

export const replacements: ReferencePage = {
  title: "Local replacement selectors",
  summary: "Add centers or pairs of apex nodes.",
  intro: "mkLRS(shape, sel?) describes one replacement. Pass the quoted shape name and an optional selector to choose faces, then give the resulting list to localReplace. This example adds centers to two random quads.",
  example: `lrs part = mkLRS("quadCentralize", "(rpkn 2 (all quad))");
modify([localReplace([part])], rectB(4, 4));`,
  groups: [
    {
      title: "Quads",
      note: "A quad is a four-edge cycle without a diagonal. The default selector is (all quad).",
      entries: [
        ['"quadCentralize"', "Connect a new center to all four corners. Keep the four original sides."],
        ['"quadCentering"', "Connect a new center to the four corners and remove the four sides. This also affects any neighboring face sharing a removed side."],
        ['"quadOctarize"', "Keep the four sides and add two nodes on opposite sides of the quad in a new dimension. Join each to all four corners."],
      ],
    },
    {
      title: "Simplices and triangles",
      note: 'For a simplex shape, supply a selector so mkLRS can infer the dimension. Use "(all simp 3)" for all tetrahedra. The triangle names already specify dimension 2.',
      entries: [
        ['"simpCentralize"', "Connect a new center to every node of the selected simplex and keep all original edges."],
        ['"simpCentering"', "Connect a new center to every node of the selected simplex and remove all original edges."],
        ['"triCentralize"', "Add a triangle center and keep its three sides."],
        ['"triCentering"', "Add a triangle center and remove its three sides."],
      ],
    },
  ],
};

export const forms: ReferencePage = {
  title: "Form selectors",
  summary: "Fill triangles and quads with grids.",
  intro: "mkFormSel(pattern, sel?) pairs a quoted pattern name with the faces to fill. Omit the selector for all matching faces. Pass one or more patterns to form with a common side width. Shared sides join even between triangles and quads.",
  example: `formsel triangles = mkFormSel("triForm");
formsel squares = mkFormSel("quadForm");
modify([form(4, [triangles, squares])], snubsqB(3, 3));`,
  groups: [
    {
      title: "Patterns",
      note: "For width w, the square patterns start with w by w corner nodes. Only quadDiagForm adds extra center nodes.",
      entries: [
        ['"triForm"', 'Fill triangles with triangular grids. "triangleForm" is also accepted. The direct modifier is triangleForm(w, sel?).'],
        ['"quadForm"', "Join horizontal and vertical neighbors."],
        ['"quadDiagForm"', "Join each of the (w − 1)² centers to its four diagonal corners."],
        ['"quadKnightForm"', "Join pairs a knight’s move apart."],
        ['"quadBishopForm"', "Join immediate diagonal neighbors."],
      ],
    },
  ],
};
