import { label } from "../../../web/dom.js";

/** Use the one-based stone numbers from Go's turn schedule and move labels. */
export function stoneMarker(colors: readonly string[], stone: number): HTMLElement {
  const circle = label("span", "⬤");
  circle.style.color = colors[stone - 1];
  const marker = label("span", "", "go-stone");
  marker.setAttribute("role", "img");
  marker.setAttribute("aria-label", `Color ${stone}`);
  marker.append(circle, `(${stone})`);
  return marker;
}
