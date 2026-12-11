import { element } from "./dom.js";

export function installBoardFullscreen(main: HTMLElement, changed: (active: boolean) => void): void {
  const toggle = element("fullscreen-toggle");
  const actions = element("fullscreen-actions");
  const exit = element("exit-fullscreen");
  const resign = element("resign-game");
  const resignMenu = resign.parentElement!;
  const nextItem = resign.nextSibling;
  let active = false;
  let native = false;

  function show(next: boolean): void {
    if (next === active) return;
    active = next;
    if (!active) native = false;
    document.body.classList.toggle("board-fullscreen", active);
    actions.hidden = !active;
    toggle.setAttribute("aria-pressed", String(active));
    if (active) actions.prepend(resign);
    else resignMenu.insertBefore(resign, nextItem);
    changed(active);
    (active ? exit : toggle).focus({ preventScroll: true });
  }

  function leave(): void {
    if (document.fullscreenElement === main) {
      const finishExit = () => {
        if (document.fullscreenElement !== main) show(false);
      };
      void document.exitFullscreen().then(finishExit, finishExit);
    } else show(false);
  }

  toggle.addEventListener("click", () => {
    if (active) return;
    if (document.fullscreenEnabled && main.requestFullscreen) {
      // The same layout fills the page if the browser declines native fullscreen.
      void main.requestFullscreen().catch(() => {});
    }
    show(true);
  });
  exit.addEventListener("click", leave);
  document.addEventListener("fullscreenchange", () => {
    const wasNative = native;
    native = document.fullscreenElement === main;
    if (wasNative && !native) show(false);
    if (native && !active) leave();
  });
  window.addEventListener("keydown", event => {
    if (active && event.key === "Escape" && !event.defaultPrevented && !document.querySelector("dialog[open]")) {
      event.preventDefault();
      leave();
    }
  });
}
