import type { Point } from "./board-geometry.js";

export function boardGestures(
  frame: HTMLElement,
  options: { enabled(): boolean; drag(dx: number, dy: number): void; pinch(factor: number): void },
): () => boolean {
  const page = frame.ownerDocument;
  const pointers = new Map<number, Point>();
  let distance = 0;
  let suppressClick = false;
  frame.addEventListener("dragstart", event => {
    if (frame.classList.contains("graph")) event.preventDefault();
  });
  frame.addEventListener("pointerdown", event => {
    if (!options.enabled() || event.button !== 0 || !(event.target instanceof Element)) return;
    if (!pointers.size) {
      distance = 0;
      suppressClick = false;
    }
    pointers.set(event.pointerId, [event.clientX, event.clientY]);
    // Keep tracking across the board edge, and leave taps targeted at the pressed square.
    event.target.setPointerCapture(event.pointerId);
    if (pointers.size > 1) {
      suppressClick = true;
      for (const pointer of pointers.keys()) frame.setPointerCapture(pointer);
    }
  });
  const release = (event: PointerEvent) => {
    if (!pointers.delete(event.pointerId)) return;
    if (event.type === "pointercancel") suppressClick = true;
    if (!pointers.size) setTimeout(() => { if (!pointers.size) suppressClick = false; }, 0);
  };
  // Continue a gesture even if the browser targets the area outside the board.
  page.addEventListener("pointermove", event => {
    const previous = pointers.get(event.pointerId);
    if (!previous) return;
    if (!(event.buttons & 1)) { release(event); return; }
    const dx = event.clientX - previous[0], dy = event.clientY - previous[1];
    const other = [...pointers].find(([id]) => id !== event.pointerId)?.[1];
    pointers.set(event.pointerId, [event.clientX, event.clientY]);
    if (other) {
      const before = Math.hypot(previous[0] - other[0], previous[1] - other[1]);
      if (before > 12) options.pinch(Math.hypot(event.clientX - other[0], event.clientY - other[1]) / before);
      return;
    }
    distance += Math.hypot(dx, dy);
    if (distance < 6) return;
    if (!frame.hasPointerCapture(event.pointerId)) frame.setPointerCapture(event.pointerId);
    suppressClick = true;
    options.drag(dx, dy);
  });
  page.addEventListener("pointerup", release);
  page.addEventListener("pointercancel", release);
  page.defaultView?.addEventListener("blur", () => { pointers.clear(); suppressClick = false; });
  return () => suppressClick;
}
