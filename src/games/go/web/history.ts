import { indexOfId } from "../../../core/id.js";
import type { Move } from "../../../core/move.js";
import type { OpenGame } from "../../catalog.js";
import { label } from "../../../web/dom.js";
import { stoneId } from "../move.js";

export function goMoveLabel({ board, colors }: OpenGame["info"], move: Move): HTMLElement | undefined {
  const { at, stone } = move.fields;
  if (at?.kind !== "vertex" || stone?.kind !== "option") return;
  // A single seat can play several colors, even on the same turn.
  const index = colors.findIndex((_, i) => stoneId(i + 1) === stone.id);
  if (index < 0) return;

  const circle = label("span", "⬤", "tree-color");
  circle.style.color = colors[index];
  const marker = label("span", "", "tree-marker");
  marker.setAttribute("role", "img");
  marker.setAttribute("aria-label", `Color ${index + 1}`);
  marker.append(circle, `(${index + 1})`);
  const text = label("span", "");
  text.append(marker, ` · ${board.vertices[indexOfId(at.id)].label}`);
  return text;
}
