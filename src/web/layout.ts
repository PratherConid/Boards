import { element } from "./dom.js";

function installPanelTabs() {
  const tabs = [...document.querySelectorAll<HTMLButtonElement>("[data-tab]")];
  const activate = (tab: HTMLButtonElement) => {
    for (const peer of tabs) {
      const selected = peer === tab;
      peer.setAttribute("aria-selected", String(selected));
      peer.tabIndex = selected ? 0 : -1;
      element(`${peer.dataset.tab}-tab`).hidden = !selected;
    }
  };
  for (const [index, tab] of tabs.entries()) {
    tab.addEventListener("click", () => activate(tab));
    tab.addEventListener("keydown", event => {
      const target = event.key === "ArrowRight" ? (index + 1) % tabs.length
        : event.key === "ArrowLeft" ? (index + tabs.length - 1) % tabs.length
          : event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : undefined;
      if (target === undefined) return;
      event.preventDefault();
      activate(tabs[target]);
      tabs[target].focus();
    });
  }
  return activate;
}

export interface WorkspaceLayout {
  closeGames(): void;
  showGameDetails(): void;
  dismissGameDetails(): void;
}

export function installLayout(): WorkspaceLayout {
  const workspace = element("workspace");
  const games = element("games-panel");
  const panel = element("game-panel");
  const main = element("main-area");
  const focusedToggle = element("focused-toggle");
  const exitFocused = element("exit-focused");
  const narrowGames = matchMedia("(max-width: 1080px), (max-height: 510px)");
  const narrowPanel = matchMedia("(max-width: 720px), (max-height: 510px)");
  const menus = [...document.querySelectorAll<HTMLDetailsElement>(".tool-menu")];
  let showGames = true, showPanel = true;
  let overlay: "games" | "panel" | null = null;
  let expanded = false;
  let focusedMode = false;
  let opener: HTMLElement | null = null;

  const render = () => {
    document.body.classList.toggle("focused-mode", focusedMode);
    focusedToggle.setAttribute("aria-pressed", String(focusedMode));
    workspace.classList.toggle("games-hidden", !showGames);
    workspace.classList.toggle("panels-hidden", !showPanel);
    workspace.classList.toggle("games-overlay", overlay === "games");
    workspace.classList.toggle("panels-overlay", overlay === "panel");
    workspace.classList.toggle("panel-expanded", expanded);
    workspace.classList.toggle("has-overlay", overlay !== null || expanded);
    element("panel-backdrop").hidden = focusedMode || (overlay === null && !expanded);
    const gamesVisible = !focusedMode && (overlay === "games" || (!narrowGames.matches && showGames && !expanded));
    const panelVisible = !focusedMode && (overlay === "panel" || expanded || (!narrowPanel.matches && showPanel));
    element("games-toggle").setAttribute("aria-expanded", String(gamesVisible));
    element("panel-toggle").setAttribute("aria-expanded", String(panelVisible));
    element("panel-expand").setAttribute("aria-pressed", String(expanded));
    element("panel-expand").textContent = expanded ? "Restore" : "Expand";
    games.inert = !gamesVisible || overlay === "panel" || expanded;
    panel.inert = !panelVisible || overlay === "games";
    main.inert = !focusedMode && (overlay !== null || expanded);
  };
  const close = () => {
    overlay = null;
    expanded = false;
    render();
    opener?.focus({ preventScroll: true });
    opener = null;
  };
  const openOverlay = (target: "games" | "panel") => {
    opener = element(target === "games" ? "games-toggle" : "panel-toggle");
    overlay = target;
    expanded = false;
    render();
    element(target === "games" ? "games-close" : "panel-close").focus({ preventScroll: true });
  };
  element("games-toggle").addEventListener("click", () => {
    if (narrowGames.matches) {
      if (overlay === "games") close();
      else openOverlay("games");
    } else {
      if (expanded || overlay) close();
      showGames = !showGames;
      render();
    }
  });
  element("panel-toggle").addEventListener("click", () => {
    if (expanded || overlay === "panel") close();
    else if (narrowPanel.matches) openOverlay("panel");
    else { showPanel = !showPanel; render(); }
  });
  element("games-close").addEventListener("click", () => {
    if (overlay === "games") close();
    else { showGames = false; render(); element("games-toggle").focus(); }
  });
  element("panel-close").addEventListener("click", () => {
    if (expanded || overlay === "panel") close();
    else { showPanel = false; render(); element("panel-toggle").focus(); }
  });
  element("panel-expand").addEventListener("click", () => {
    if (expanded) {
      expanded = false;
      render();
    } else {
      expanded = true;
      opener ??= element("panel-expand");
      render();
      element("panel-close").focus({ preventScroll: true });
    }
  });
  element("panel-backdrop").addEventListener("click", close);
  const updateViewport = () => {
    if (!focusedMode && ((overlay === "games" && !narrowGames.matches) || (overlay === "panel" && !narrowPanel.matches && !expanded))) close();
    else render();
  };
  narrowGames.addEventListener("change", updateViewport);
  narrowPanel.addEventListener("change", updateViewport);
  const setFocusedMode = (active: boolean) => {
    focusedMode = active;
    if (active) for (const menu of menus) menu.open = false;
    updateViewport();
    (active ? exitFocused : focusedToggle).focus({ preventScroll: true });
  };
  focusedToggle.addEventListener("click", () => setFocusedMode(true));
  exitFocused.addEventListener("click", () => setFocusedMode(false));
  window.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.defaultPrevented || document.querySelector("dialog[open]")) return;
    if (focusedMode) {
      event.preventDefault();
      setFocusedMode(false);
      return;
    }
    const menu = menus.find(menu => menu.open);
    if (menu) {
      event.preventDefault();
      menu.open = false;
      menu.querySelector("summary")?.focus({ preventScroll: true });
    } else if (overlay || expanded) {
      event.preventDefault();
      close();
    }
  });
  const activateTab = installPanelTabs();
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
    closeGames() { if (overlay === "games") close(); },
    dismissGameDetails() { if ((overlay === "panel" || expanded) && !element("game-tab").hidden) close(); },
    showGameDetails() {
      if (overlay === "games") close();
      if (narrowPanel.matches && !expanded) openOverlay("panel");
      else { showPanel = true; render(); }
      const tab = element<HTMLButtonElement>("game-tab-button");
      activateTab(tab);
      panel.scrollTop = 0;
      tab.focus({ preventScroll: true });
    },
  };
}
