import type { Point } from "./geometry.js";

const dragThreshold = 4;

export function boardGestures(
  canvas: HTMLCanvasElement,
  options: {
    enabled(): boolean;
    drag(dx: number, dy: number, pan: boolean): void;
    zoom(factor: number): void;
    tap(x: number, y: number): void;
  },
): () => void {
  const page = canvas.ownerDocument;
  const pointers = new Map<number, Point>();
  let origin: Point = [0, 0];
  let moved = false;
  let pan = false;
  canvas.addEventListener("dragstart", event => event.preventDefault());
  canvas.addEventListener("pointerdown", event => {
    if (event.button !== 0) return;
    const at: Point = [event.clientX, event.clientY];
    if (!pointers.size) {
      origin = at;
      moved = false;
      pan = event.shiftKey;
    } else {
      moved = true;
      pan = true;
    }
    pointers.set(event.pointerId, at);
    canvas.setPointerCapture(event.pointerId);
  });
  page.addEventListener("pointermove", event => {
    const previous = pointers.get(event.pointerId);
    if (!previous) return;
    if (!(event.buttons & 1)) { pointers.delete(event.pointerId); return; }
    const x = event.clientX, y = event.clientY;
    pointers.set(event.pointerId, [x, y]);
    const other = [...pointers].find(([id]) => id !== event.pointerId)?.[1];
    if (other) {
      if (!options.enabled()) return;
      const before = Math.hypot(previous[0] - other[0], previous[1] - other[1]);
      const after = Math.hypot(x - other[0], y - other[1]);
      options.drag((x - previous[0]) / 2, (y - previous[1]) / 2, true);
      if (before > 12 && after > 12) options.zoom(after / before);
      return;
    }
    if (!moved && Math.hypot(x - origin[0], y - origin[1]) < dragThreshold) return;
    moved = true;
    if (options.enabled()) options.drag(x - previous[0], y - previous[1], pan);
  });
  page.addEventListener("pointerup", event => {
    if (!pointers.delete(event.pointerId) || moved) return;
    if (Math.hypot(event.clientX - origin[0], event.clientY - origin[1]) < dragThreshold) {
      options.tap(event.clientX, event.clientY);
    }
  });
  page.addEventListener("pointercancel", event => { pointers.delete(event.pointerId); moved = true; });
  canvas.addEventListener("lostpointercapture", event => {
    if (pointers.delete(event.pointerId)) moved = true;
  });
  const cancel = () => pointers.clear();
  page.defaultView?.addEventListener("blur", cancel);
  canvas.addEventListener("wheel", event => {
    if (!options.enabled() || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
      : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? canvas.clientHeight : 1;
    options.zoom(Math.exp(Math.max(-.6, Math.min(.6, -event.deltaY * unit * .0016))));
  }, { passive: false });
  return cancel;
}
