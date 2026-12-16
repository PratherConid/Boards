import { element } from "./dom.js";
import { controlTabs, Workspace } from "./workspace.js";

export interface WorkspaceLayout {
  beginOpen(): () => boolean;
  cancelOpen(): void;
  openBoard(request?: string): void;
  resolveRequest(request: string): void;
}

export function installLayout(): WorkspaceLayout {
  const root = element("workspace");
  const controlPanel = element("control-panel");
  const compact = matchMedia("(max-width: 720px), (max-height: 510px)");
  const split = matchMedia("(max-width: 1080px)");
  const space = () => compact.matches ? "compact" : split.matches ? "split" : "wide";
  const workspace = new Workspace(space());
  const menus = [...document.querySelectorAll<HTMLDetailsElement>(".tool-menu")];
  const focus = (id: string) => element(id).focus({ preventScroll: true });
  const expand = element("control-expand");
  const tabs = controlTabs.map(tab => ({ tab, button: element(`${tab}-tab-button`), content: element(`${tab}-tab`) }));

  function render() {
    const { tab, focused, games, control, layer, front } = workspace.view;
    document.body.classList.toggle("focused-mode", focused);
    element("focused-toggle").setAttribute("aria-pressed", String(focused));
    root.classList.toggle("games-hidden", !games.docked);
    root.classList.toggle("control-hidden", !control.docked);
    root.classList.toggle("games-overlay", layer === "games");
    root.classList.toggle("control-overlay", layer === "control");
    root.classList.toggle("control-expanded", layer === "expanded");
    element("panel-backdrop").hidden = front === null;
    element("main-area").inert = front !== null;
    element("games-panel").inert = !games.interactive;
    controlPanel.inert = !control.interactive;
    element("games-toggle").setAttribute("aria-expanded", String(games.visible));
    element("control-toggle").setAttribute("aria-expanded", String(control.visible));
    expand.setAttribute("aria-pressed", String(layer === "expanded"));
    expand.textContent = layer === "expanded" ? "Restore" : "Expand";
    for (const item of tabs) {
      const selected = item.tab === tab;
      item.button.setAttribute("aria-selected", String(selected));
      item.button.tabIndex = selected ? 0 : -1;
      item.content.hidden = !selected;
    }
  }

  function select(index: number) {
    const { tab } = tabs[index];
    workspace.select(tab);
    render();
  }
  for (const [index, { button }] of tabs.entries()) {
    button.addEventListener("click", () => select(index));
    button.addEventListener("keydown", event => {
      const target = event.key === "ArrowRight" ? (index + 1) % tabs.length
        : event.key === "ArrowLeft" ? (index + tabs.length - 1) % tabs.length
          : event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : undefined;
      if (target === undefined) return;
      event.preventDefault();
      select(target);
      tabs[target].button.focus();
    });
  }

  for (const side of ["games", "control"] as const) {
    element(`${side}-toggle`).addEventListener("click", () => {
      workspace.toggle(side);
      render();
      if (workspace.view.front === side) focus(`${side}-close`);
    });
    element(`${side}-close`).addEventListener("click", () => {
      workspace.close(side);
      render();
      focus(`${side}-toggle`);
    });
  }
  expand.addEventListener("click", () => {
    workspace.expand();
    render();
  });
  function dismiss() {
    const { front } = workspace.view;
    workspace.dismiss();
    render();
    if (front) focus(`${front}-toggle`);
  }
  element("panel-backdrop").addEventListener("click", dismiss);
  function resize() {
    const active = document.activeElement;
    const games = element("games-panel");
    workspace.resize(space(), controlPanel.contains(active) ? "control" : games.contains(active) ? "games" : undefined);
    render();
    if (workspace.view.focused) return;
    if (controlPanel.contains(active) && !workspace.view.control.interactive) focus("control-toggle");
    if (games.contains(active) && !workspace.view.games.interactive) focus("games-toggle");
  }
  compact.addEventListener("change", resize);
  split.addEventListener("change", resize);

  function setFocused(active: boolean) {
    workspace.focus(active);
    if (active) for (const menu of menus) menu.open = false;
    render();
    const { front } = workspace.view;
    focus(active ? "exit-focused" : front ? `${front}-close` : "focused-toggle");
  }
  element("focused-toggle").addEventListener("click", () => setFocused(true));
  element("exit-focused").addEventListener("click", () => setFocused(false));
  window.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.defaultPrevented || document.querySelector("dialog[open]")) return;
    const menu = menus.find(menu => menu.open);
    if (workspace.view.focused) setFocused(false);
    else if (menu) {
      menu.open = false;
      menu.querySelector("summary")?.focus({ preventScroll: true });
    } else if (workspace.view.front) dismiss();
    else return;
    event.preventDefault();
  });
  for (const item of document.querySelectorAll<HTMLButtonElement>(".dialog-close")) {
    item.addEventListener("click", () => item.closest("dialog")?.close());
  }
  for (const menu of menus) {
    menu.addEventListener("click", event => {
      if (!(event.target as HTMLElement).closest("button")) return;
      const focused = menu.contains(document.activeElement);
      menu.open = false;
      if (focused) menu.querySelector("summary")?.focus({ preventScroll: true });
    });
    menu.addEventListener("toggle", () => {
      if (menu.open) for (const other of menus) if (other !== menu) other.open = false;
    });
  }
  document.addEventListener("pointerdown", event => {
    for (const menu of menus) if (menu.open && !menu.contains(event.target as Node)) menu.open = false;
  });
  render();
  return {
    beginOpen: () => workspace.beginOpen(),
    cancelOpen: () => workspace.cancelOpen(),
    openBoard(request) {
      const { front } = workspace.view;
      workspace.openBoard(request);
      render();
      if (request) {
        element("game-tab").scrollTop = 0;
        focus("game-tab-button");
      } else if (front) focus(`${front}-toggle`);
    },
    resolveRequest(request) {
      const { front } = workspace.view;
      if (!workspace.resolve(request)) return;
      render();
      if (front && !workspace.view.front) focus(`${front}-toggle`);
    },
  };
}
