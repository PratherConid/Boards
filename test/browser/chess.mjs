import assert from "node:assert/strict";
import { openLocal } from "./page.mjs";

export async function desktop(page) {
  const {
    send, on, evaluate, waitFor, click, square, historyNode, viewedNode, historyState, boardCenter,
    mouseClickControl, mouseClick, boardBounds, focusedControlsAligned,
  } = page;
  await openLocal(page);
  let resignationPrompt;
  on("Page.javascriptDialogOpening", async ({ message }) => {
    resignationPrompt = message;
    await send("Page.handleJavaScriptDialog", { accept: false });
  });
  assert.ok(await evaluate('document.querySelector("#export-pgn")?.dataset.exportFormat === "pgn"'));
  assert.ok(await evaluate(`[...document.querySelectorAll("#board canvas, #setup-preview-board canvas")].every(canvas => {
    const gl = canvas.getContext("webgl2");
    return gl && gl.isEnabled(gl.DEPTH_TEST) && gl.getError() === gl.NO_ERROR;
  })`));
  assert.equal(await evaluate('document.getElementById("game-title").textContent'), "Chess");
  assert.equal(await evaluate("window.countStorageAccesses()"), 0);
  const legacySave = await evaluate("window.readLegacySave()");
  await evaluate('(()=>{ const input=document.getElementById("command-input"); input.focus(); input.value="play e2 e"; })()');
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
  assert.equal(await evaluate('document.getElementById("command-input").value'), "play e2 e");
  await evaluate('(()=>{ const input=document.getElementById("command-input"); input.focus(); input.value="play e2 e4"; })()');
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
  assert.equal(await evaluate('document.getElementById("command-input").value'), "play e2 e4 ");
  await evaluate('document.getElementById("command-input").value=""');
  const chessAtReset = await boardCenter("a1");
  const viewLocked = () => evaluate('document.getElementById("lock-view").getAttribute("aria-pressed") === "true"');
  const wheelZoom = async () => {
    await evaluate('document.querySelector("#board canvas").dispatchEvent(new WheelEvent("wheel", { deltaY: -180, cancelable: true }))');
    await boardBounds();
  };
  assert.deepEqual(await evaluate('Array.from(document.querySelectorAll("#view-menu button"), b => b.textContent)'),
    ["Zoom in", "Zoom out", "Reset", "Lock board", "Reset and Lock"]);
  await wheelZoom();
  assert.ok((await boardCenter("a1")).x < chessAtReset.x - 2);
  await page.activate("#view-menu summary");
  await page.activate("#reset-and-lock");
  await boardBounds();
  assert.deepEqual(await boardCenter("a1"), chessAtReset);
  assert.ok(await viewLocked());
  await click("#zoom-in");
  await waitFor(`document.querySelector('#board [data-label="a1"]').getBoundingClientRect().x < ${chessAtReset.x - 2}`);
  await click("#zoom-out");
  await boardBounds();
  assert.deepEqual(await boardCenter("a1"), chessAtReset, "zoom out restores the locked view");
  await wheelZoom();
  assert.deepEqual(await boardCenter("a1"), chessAtReset, "the view lock blocks wheel zoom");
  await click("#lock-view");
  await click("#reset-view");
  const desktopBoard = await boardBounds();
  await mouseClick("e2");
  await waitFor('!document.getElementById("cancel-move").disabled');
  assert.deepEqual(await boardBounds(), desktopBoard, "selecting a Chess piece keeps the desktop board still");
  const { x, y } = await boardCenter("e2");
  const selectedTile = async () => (await send("Page.captureScreenshot", {
    clip: { x: x - 24, y: y - 24, width: 48, height: 48, scale: 1 },
  })).data;
  const clicked = await selectedTile();
  for (const key of ["ArrowRight", "ArrowLeft"]) {
    await send("Input.dispatchKeyEvent", { type: "keyDown", key, code: key });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key, code: key });
  }
  await boardBounds();
  assert.equal(await evaluate("document.activeElement.dataset.label"), "e2");
  assert.ok(await selectedTile() !== clicked, "keyboard navigation draws a focus ring over the selection");
  await evaluate("document.activeElement.blur()");
  await boardBounds();
  assert.ok(await selectedTile() === clicked, "pointer selection does not draw a keyboard focus ring");
  await mouseClickControl("#focused-toggle");
  await waitFor('document.activeElement?.id === "exit-focused"');
  assert.ok((await boardBounds())[2] > desktopBoard[2], "Focused mode widens the canvas");
  assert.equal(await evaluate("document.fullscreenElement"), null);
  assert.ok(await evaluate(`[".app-header", "#games-panel", "#control-panel", ".game-header", ".board-controls", "#branch-choice", "#live-node", ".command-area"]
    .every(selector => getComputedStyle(document.querySelector(selector)).display === "none")`));
  assert.ok(await focusedControlsAligned("columns"), "Focused history and actions are centered in equal halves");
  assert.ok(await evaluate('document.getElementById("focused-rewind").hidden'));
  assert.ok(await evaluate('document.getElementById("focused-resign").getClientRects().length === 1'));
  assert.ok(await evaluate('Boolean(document.querySelector("#more-menu #resign-game"))'));
  await click("#focused-resign");
  assert.equal(resignationPrompt, "Resign this game?");
  assert.ok(await evaluate('document.body.classList.contains("focused-mode")'));
  await click("#exit-focused");
  await waitFor('document.activeElement?.id === "focused-toggle"');
  assert.equal(await evaluate('document.getElementById("cancel-move").disabled'), false);
  assert.deepEqual(await boardBounds(), desktopBoard, "leaving Focused mode restores the canvas dimensions");
  await mouseClick("e4");
  await waitFor('document.getElementById("ply-number").textContent === "Ply 1"');
  await click("#first-node");
  await mouseClick("d2");
  await mouseClick("d4");
  await waitFor(`${viewedNode} === "2"`);
  // A fork must leave the history row stable in wide and wrapped layouts.
  const barHeight = () => evaluate('document.querySelector(".game-controls-bottom").offsetHeight');
  assert.equal(await barHeight(), await evaluate('document.querySelector(".game-controls-top").offsetHeight'),
    "the two control rows have equal height when history fits on one line");
  for (const [width, height] of [[568, 320], [800, 720], [1366, 768]]) {
    await page.viewport(width, height);
    // The viewport changes before the media query listeners update the docks.
    await boardBounds();
    const before = await barHeight();
    await page.activate("#previous-node");
    assert.ok(await evaluate('document.getElementById("branch-select").offsetWidth > 0'));
    assert.equal(await barHeight(), before, `Continuations resized the control bar at ${width}×${height}`);
    assert.ok(await evaluate(`(() => {
      const height = document.querySelector("#view-menu summary").offsetHeight;
      return [...document.querySelectorAll(".history-controls button, #live-node")].every(button =>
        button.offsetHeight === height && button.scrollWidth <= button.clientWidth);
    })()`), `Navigation buttons should match View and fit their labels at ${width}×${height}`);
    await page.setupFields({ "branch-select": "2" });
    await waitFor(`${viewedNode} === "2"`);
  }
  await square("d7");
  await square("d5");
  await waitFor(`${viewedNode} === "3"`);
  await historyNode(2);
  await square("g8");
  await square("f6");
  await waitFor(`${viewedNode} === "4"`);
  await square("c2");
  await square("c4");
  await waitFor(`${viewedNode} === "5"`);
  assert.deepEqual(await historyState(), { rows: [[5], [3, 4], [1, 2], [0]], path: [5, 4, 2, 0], viewed: 5 });
  assert.ok(await evaluate(`(() => {
    const [left, right] = [3, 4].map(id => document.querySelector("#move-tree [data-node='" + id + "']").getBoundingClientRect());
    return left.top === right.top && left.right <= right.left;
  })()`));
  await historyNode(2);
  assert.deepEqual(await historyState(), { rows: [[3, 4], [1, 2], [0]], path: [3, 2, 0], viewed: 2 });
  await click("#next-node");
  assert.equal(await evaluate(viewedNode), "3");
  await historyNode(2);
  await square("g8");
  await square("f6");
  await waitFor(`${viewedNode} === "4"`);
  assert.deepEqual(await historyState(), { rows: [[5], [3, 4], [1, 2], [0]], path: [5, 4, 2, 0], viewed: 4 });
  await click("#first-node");
  assert.deepEqual(await historyState(), { rows: [[5], [3, 4], [1, 2], [0]], path: [5, 4, 2, 0], viewed: 0 });
  await click("#last-node");
  assert.equal(await evaluate(viewedNode), "5");

  // Extend the selected variation to ply 12. Siblings make the node IDs differ from the plies.
  for (const move of ["e7e6", "b1c3", "d7d5", "g1f3", "b8c6", "e2e3", "f8d6", "f1d3", "a7a6"]) {
    await square(move.slice(0, 2));
    await square(move.slice(2));
  }
  await waitFor(`${viewedNode} === "14"`);
  assert.ok(await evaluate('document.getElementById("forward-ten").disabled'));
  await click("#back-ten");
  assert.equal(await evaluate(viewedNode), "4");
  await click("#back-ten");
  assert.equal(await evaluate(viewedNode), "0");
  assert.ok(await evaluate('document.getElementById("back-ten").disabled'));
  await click("#forward-ten");
  assert.equal(await evaluate(viewedNode), "12");
  await click("#forward-ten");
  assert.equal(await evaluate(viewedNode), "14");
  await click("#first-node");
  assert.equal(await evaluate('document.getElementById("branch-select").options.length'), 3);
  await click("#live-node");
  assert.deepEqual(await historyState(), { rows: [[1, 2], [0]], path: [1, 0], viewed: 1 });
  assert.match(await evaluate('document.querySelector("#board [data-label=e4]").getAttribute("aria-label")'), /pawn/);
  await click("#first-node");
  await historyNode(2);
  await click("#lock-view");
  await click("#more-menu summary");
  await click("#copy-position");
  await waitFor('document.querySelector("#board [data-label=d4]").getAttribute("aria-label").includes("pawn")');
  assert.equal(await viewLocked(), false, "the new Chess game starts unlocked");
  await wheelZoom();
  assert.ok((await boardCenter("a1")).x < chessAtReset.x - 2);
  await square("d7");
  await square("d5");
  await waitFor('document.getElementById("ply-number").textContent === "Ply 2"');
  assert.equal(await evaluate('document.querySelectorAll("#local-games button").length'), 2);
  await click("#local-games button:last-child");
  assert.ok(await viewLocked(), "returning to the original game restores its lock");
  await boardBounds();
  const beforeWheel = await boardCenter("a1");
  await wheelZoom();
  assert.deepEqual(await boardCenter("a1"), beforeWheel);

  assert.equal(await evaluate("window.countStorageAccesses()"), 0);
  await send("Page.reload");
  await waitFor('document.querySelectorAll("#board .board-vertex").length === 64 && document.getElementById("game-title").textContent === "Chess"');
  assert.equal(await evaluate('document.getElementById("ply-number").textContent'), "Ply 0");
  assert.equal(await evaluate('document.querySelectorAll("#local-games button").length'), 1);
  assert.equal(await evaluate("window.countStorageAccesses()"), 0);
  assert.equal(await evaluate("window.readLegacySave()"), legacySave);
}

export async function mobile(page) {
  const {
    send, evaluate, waitFor, square, viewedNode, tap, boardBounds, focusedControlsAligned,
    phone,
  } = page;
  await openLocal(page);
  await square("d2");
  await square("d4");
  await waitFor(`${viewedNode} === "1"`);
  await square("d7");
  await square("d5");
  await waitFor(`${viewedNode} === "2"`);
  await phone();
  assert.ok(await evaluate(`(() => {
    const controls = document.querySelector(".history-controls");
    const buttons = [...controls.querySelectorAll("button")];
    return buttons.length === 6 && controls.scrollWidth <= controls.clientWidth
      && buttons.every(button => button.offsetTop === buttons[0].offsetTop && button.scrollWidth <= button.clientWidth);
  })()`), "All six navigation buttons fit on one row on a narrow phone");
  await tap("#back-ten");
  await waitFor(`${viewedNode} === "0"`);
  await tap("#forward-ten");
  await waitFor(`${viewedNode} === "2"`);
  const mobileBoard = await boardBounds();
  const cancelDisabled = 'document.querySelector("#cancel-move:disabled")?.getClientRects().length === 1';
  assert.ok(await evaluate(cancelDisabled), "Cancel stays visible before a move starts");
  await tap('#board [data-label="e2"]');
  await waitFor('!document.getElementById("cancel-move").disabled');
  assert.deepEqual(await boardBounds(), mobileBoard, "selecting a Chess piece keeps the phone board still");
  await evaluate('Element.prototype.requestFullscreen = async () => { window.fullscreenRequested = true; }');
  await tap("#focused-toggle");
  await waitFor('document.body.classList.contains("focused-mode")');
  const focusedBoard = await boardBounds();
  assert.ok(focusedBoard[3] > mobileBoard[3], "Focused mode expands the phone canvas");
  assert.ok(await focusedControlsAligned("rows"), "Focused history and actions each have a centered phone row");
  await tap("#cancel-move");
  await waitFor(cancelDisabled);
  assert.deepEqual(await boardBounds(), focusedBoard, "disabling Cancel keeps the focused board still");
  assert.ok(await focusedControlsAligned("rows"), "both rows stay centered after canceling");
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await waitFor('!document.body.classList.contains("focused-mode")');
  assert.ok(await evaluate(cancelDisabled), "Cancel stays disabled on return to normal mode");
  assert.deepEqual(await boardBounds(), mobileBoard, "canceling the selection keeps the phone board still");
  await tap("#focused-toggle");
  await waitFor('document.body.classList.contains("focused-mode")');
  const ply = 'document.getElementById("ply-number").innerText';
  await tap("#previous-node");
  await waitFor(`${ply} === "Ply 1"`);
  assert.ok(await evaluate('document.getElementById("focused-rewind").hidden'));
  await tap("#next-node");
  await waitFor(`${ply} === "Ply 2" && document.getElementById("game-mode").textContent.endsWith("Live")`);
  assert.deepEqual(await boardBounds(), focusedBoard, "stepping through history keeps the focused board still");
  await tap("#exit-focused");
  await waitFor('!document.body.classList.contains("focused-mode")');
  assert.equal(await evaluate("Boolean(window.fullscreenRequested)"), false);
}
