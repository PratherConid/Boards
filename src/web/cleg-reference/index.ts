import type { ReferencePage } from "../reference.js";
import { boards } from "./boards.js";
import { functions } from "./functions.js";
import { forms, modifiers, replacements } from "./modifiers.js";
import { selectors } from "./selectors.js";

// Adapted from Goes' Cleg reference. Examples run in the shared Board Constructor.
export const clegReference: ReferencePage = {
  title: "Cleg reference",
  intro: "End your program with a board expression, such as this 9 × 9 grid.",
  example: "rectB(9, 9);",
  children: [boards, modifiers, selectors, replacements, forms, functions],
};
