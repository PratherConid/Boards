import assert from "node:assert/strict";
import { MatchSession } from "../../dist/src/match/session.js";

function controls({ send, evaluate, waitFor }) {
  const click = (selector, sessionId) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`, sessionId);
  const square = (name, sessionId) => click(`#board [data-label="${name}"]`, sessionId);
  const historyNode = node => click(`#move-tree [data-node="${node}"]`);
  const viewedNode = 'document.querySelector("#move-tree [aria-current=step]")?.dataset.node';
  const historyState = () => evaluate(`(() => {
    const tree = document.getElementById("move-tree");
    return {
      rows: Array.from(tree.children, row => Array.from(row.children, item => Number(item.dataset.node))),
      path: Array.from(tree.querySelectorAll("[aria-pressed=true]"), item => Number(item.dataset.node)),
      viewed: Number(${viewedNode}),
    };
  })()`);
  const center = selector => evaluate(`(() => {
      const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`);
  const boardCenter = name => center(`#board [data-label="${name}"]`);
  const clearColor = id => `(() => {
    const gl = document.querySelector("#${id} canvas").getContext("webgl2");
    return Array.from(gl.getParameter(gl.COLOR_CLEAR_VALUE), channel => Math.round(channel * 255)).join(",");
  })()`;
  const mouseClickControl = async selector => {
    const at = await center(selector);
    await send("Input.dispatchMouseEvent", { type: "mousePressed", ...at, button: "left", buttons: 1, clickCount: 1 });
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", ...at, button: "left", clickCount: 1 });
  };
  const mouseClick = name => mouseClickControl(`#board [data-label="${name}"]`);
  const tap = async (selector, offset = 0) => {
    const { x, y } = await center(selector);
    const point = { x: x + offset, y: y + offset };
    await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
    await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  // Browser hit testing catches inert controls, covered buttons and closed menus.
  const activate = async (selector, touch = false) => {
    const reachable = await evaluate(`(() => {
      const target = document.querySelector(${JSON.stringify(selector)});
      if (!target || target.disabled || target.closest("[inert]")) return false;
      target.scrollIntoView({ block: "nearest", inline: "nearest" });
      const r = target.getBoundingClientRect();
      return target.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    })()`);
    assert.ok(reachable, "Unreachable control " + selector);
    await (touch ? tap : mouseClickControl)(selector);
  };
  const boardBounds = () => evaluate(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => {
    const { x, y, width, height } = document.getElementById("board").getBoundingClientRect();
    resolve([x, y, width, height]);
  })))`);
  const focusedControlsAligned = layout => evaluate(`(() => {
    const bar = document.querySelector(".game-controls").getBoundingClientRect();
    const ply = document.getElementById("ply-number").getBoundingClientRect();
    const buttons = Array.from(document.querySelectorAll(".turn-actions button"), b => b.getBoundingClientRect())
      .filter(rect => rect.width);
    const first = buttons[0], last = buttons.at(-1);
    if (!ply.width || !first || first.left < bar.left || last.right > bar.right) return false;
    const historyCenter = ply.left + ply.width / 2;
    const actionCenter = (first.left + last.right) / 2;
    const middle = bar.left + bar.width / 2;
    const stacked = ${layout === "rows"};
    const offset = stacked ? 0 : bar.width / 4;
    return (stacked ? ply.bottom <= first.top : ply.left < first.left && ply.top < first.bottom)
      && Math.abs(historyCenter - (middle - offset)) < 1 && Math.abs(actionCenter - (middle + offset)) < 1;
  })()`);
  const viewport = (width, height, mobile = false) =>
    send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
  const phone = async () => {
    await viewport(320, 568, true);
    await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 2 });
    await waitFor("window.innerWidth === 320");
  };
  const command = text => evaluate(`(() => {
    document.getElementById("command-input").value = ${JSON.stringify(text)};
    document.getElementById("command-form").requestSubmit();
    return document.getElementById("command-output").textContent;
  })()`);
  const setupFields = options => evaluate(`(() => {
    for (const [id, value] of Object.entries(${JSON.stringify(options)})) {
      const field = document.getElementById(id);
      if (field.type === "checkbox") field.checked = value;
      else field.value = value;
      field.dispatchEvent(new Event("change", { bubbles: true }));
    }
  })()`);
  const submitSetup = async () => {
    await waitFor('!document.getElementById("setup-submit").disabled');
    await click("#setup-submit");
  };
  const startGame = async (game, options = {}) => {
    await click("#new-game");
    await setupFields({ "setup-game": game, ...options });
    await submitSetup();
    await waitFor('!document.getElementById("setup-dialog").open && document.querySelector("#board .board-vertex")?.style.left');
  };
  return {
    click, square, historyNode, viewedNode, historyState, center, boardCenter, clearColor,
    mouseClickControl, mouseClick, tap, activate, boardBounds, focusedControlsAligned,
    viewport, phone, command, setupFields, submitSetup, startGame,
  };
}

/** Start in a fresh local game and detect any attempts to use the old saved library. */
export async function openLocal({ send, origin, waitFor }) {
  const legacyGame = new MatchSession({ game: "chess" }, "Old browser save").snapshot();
  const legacyLibrary = JSON.stringify({ active: "legacy", games: [{ id: "legacy", saved: legacyGame }] });
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
    if (location.origin !== ${JSON.stringify(origin)}) return;
    const storage = window.localStorage;
    const key = "boards.local-games.v1";
    if (storage.getItem(key) === null) storage.setItem(key, ${JSON.stringify(legacyLibrary)});
    let accesses = 0;
    Object.defineProperty(window, "localStorage", { get() { accesses++; return storage; } });
    window.countStorageAccesses = () => accesses;
    window.readLegacySave = () => storage.getItem(key);
  })()` });
  await send("Page.navigate", { url: origin });
  await waitFor('document.querySelectorAll("#board .board-vertex").length === 64');
}

export async function runScenario(browser, scenario) {
  const page = { ...browser, ...controls(browser) };
  await page.viewport(1366, 768);
  await scenario(page);
  assert.equal(await browser.evaluate("window.countStorageAccesses?.() ?? 0"), 0);
}
