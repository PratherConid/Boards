import type { ReferencePage } from "../reference.js";

export const selectors: ReferencePage = {
  title: "Selectors",
  summary: "Filter by shape, degree or chance.",
  intro: "A selector picks objects from a board. In a Cleg program, put the expression in quotes. In the Dots and Boxes Shape Selector, enter the expression directly. This example keeps the boundary of a square grid.",
  example: 'modify([nis("(deg lt 4)")], rectB(9, 9));',
  groups: [
    {
      title: "Choose a kind",
      note: "Use node, edge, tri, simp N or quad for K. A simplex of dimension N has N + 1 mutually adjacent nodes, with N ≥ 2. A tri is a simp 2. A quad is a cycle of four nodes with neither diagonal.",
      entries: [
        ["(all K)", "Select every object of kind K. For example, (all simp 3) finds all tetrahedra."],
        ["(none K)", "Select nothing of kind K."],
        ["(deg eq n)\n(deg lt n)\n(deg gt n)", "Select nodes with exactly, fewer than or more than n neighbors, respectively."],
      ],
    },
    {
      title: "Combine and expand",
      note: "A and B stand for selector expressions of the same kind. For example, (diff (all node) (deg eq 2)) excludes nodes with exactly two neighbors.",
      entries: [
        ["(union A …)", "Keep objects selected by at least one operand."],
        ["(inter A …)", "Keep objects selected by every operand."],
        ["(diff A B)", "Keep objects selected by A but absent from B."],
        ["(compl A)", "Select every object of A’s kind that A skips."],
        ["(more A)\n(more n A)", "Grow a node or edge selection by n steps, defaulting to one. Each step adds adjacent nodes or edges sharing an endpoint. Zero steps keeps the original selection."],
      ],
    },
    {
      title: "Convert between kinds",
      note: "For each target of kind K, consider source objects whose nodes contain all the target’s nodes or vice versa. For an edge and a node this means the node is an endpoint. Conversion between a simplex and a quad is undefined, including triangles.",
      entries: [
        ["(conva K A)", "Keep targets where A selects all associated objects. This includes targets with none. For example, (conva edge (deg eq 2)) keeps edges whose two endpoints both have degree 2."],
        ["(conve K A)", "Keep targets where A selects at least one associated object. For example, (conve node (all tri)) finds nodes in a triangle."],
        ["(convlt K n A)\n(conveq K n A)\n(convgt K n A)", "Keep targets with fewer than, exactly or more than n selected objects. On a square grid, (conveq edge 1 (all quad)) picks edges bordering exactly one square."],
        ["(convclt K n A)\n(convceq K n A)\n(convcgt K n A)", "Apply the same comparisons to unselected objects. For example, (convceq edge 0 A) is equivalent to (conva edge A)."],
      ],
    },
    {
      title: "Sample without replacement",
      note: "Counts are nonnegative integers. Multiply a nonnegative fraction by the selection size and round down. Both amounts are capped at the number of available objects.",
      entries: [
        ["(rrmn n A)", "Remove n randomly chosen objects from A."],
        ["(rrmp p A)", "Remove a random fraction p of A. Use 0.25 for a quarter."],
        ["(rpkn n A)", "Keep n random objects. For example, (rpkn 5 (all quad)) picks up to five quads."],
        ["(rpkp p A)", "Keep a random fraction p of A."],
      ],
    },
  ],
};
