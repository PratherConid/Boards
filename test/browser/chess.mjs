import assert from "node:assert/strict";
import { openLocal } from "./page.mjs";

export async function desktop(page) {
  const {
    send, on, evaluate, waitFor, click, square, historyNode, viewedNode, historyState, boardCenter,
    mouseClickControl, mouseClick, boardBounds, fullscreenControlsCentered,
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
  assert.equal(await evaluate('document.querySelector("#view-menu").textContent.includes("Find on board")'), false);
  await click("#lock-view");
  assert.equal(await evaluate('document.getElementById("lock-view").getAttribute("aria-pressed")'), "true");
  await click("#zoom-in");
  await waitFor(`document.querySelector('#board [data-label="a1"]').getBoundingClientRect().x < ${chessAtReset.x - 2}`);
  await click("#zoom-out");
  await boardBounds();
  assert.deepEqual(await boardCenter("a1"), chessAtReset, "zoom out restores the locked view");
  await evaluate('document.querySelector("#board canvas").dispatchEvent(new WheelEvent("wheel", { deltaY: -180, cancelable: true }))');
  await boardBounds();
  assert.deepEqual(await boardCenter("a1"), chessAtReset, "the view lock blocks wheel zoom");
  await click("#lock-view");
  await click("#reset-view");
  const desktopBoard = await boardBounds();
  await mouseClick("e2");
  await waitFor('!document.getElementById("cancel-move").hidden');
  assert.deepEqual(await boardBounds(), desktopBoard, "selecting a Chess piece keeps the desktop board still");
  await evaluate('document.addEventListener("fullscreenerror", () => { window.fullscreenDenied = true; }, { once: true })');
  await mouseClickControl("#fullscreen-toggle");
  await waitFor(`document.body.classList.contains("board-fullscreen")
    && (document.fullscreenElement?.id === "main-area" || !document.fullscreenEnabled || window.fullscreenDenied)`);
  const browserFullscreen = await evaluate('document.fullscreenElement?.id === "main-area"');
  assert.ok((await boardBounds())[2] > desktopBoard[2], "fullscreen widens the canvas");
  assert.ok(await evaluate(`[".app-header", "#games-panel", "#game-panel", ".game-header", ".game-controls-bottom", ".command-area"]
    .every(selector => getComputedStyle(document.querySelector(selector)).display === "none")`));
  assert.ok(await fullscreenControlsCentered(), "fullscreen buttons are horizontally centered on desktop");
  assert.ok(await evaluate('document.getElementById("fullscreen-rewind").disabled'));
  assert.ok(await evaluate('document.querySelector("#fullscreen-actions #fullscreen-resign")?.getClientRects().length === 1'));
  assert.ok(await evaluate('Boolean(document.querySelector("#more-menu #resign-game"))'));
  await click("#fullscreen-resign");
  assert.equal(resignationPrompt, "Resign this game?");
  assert.equal(await evaluate('document.fullscreenElement?.id === "main-area"'), browserFullscreen);
  assert.ok(await evaluate('document.body.classList.contains("board-fullscreen")'));
  await click("#exit-fullscreen");
  await waitFor('!document.fullscreenElement && document.activeElement?.id === "fullscreen-toggle"');
  assert.equal(await evaluate('document.getElementById("cancel-move").hidden'), false);
  assert.deepEqual(await boardBounds(), desktopBoard, "exiting fullscreen restores the canvas dimensions");
  await mouseClick("e4");
  await waitFor('document.getElementById("ply-number").textContent === "Ply 1"');
  await click("#first-node");
  await mouseClick("d2");
  await mouseClick("d4");
  await waitFor(`${viewedNode} === "2"`);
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
  assert.deepEqual(await historyState(), { rows: [[0], [1, 2], [3, 4], [5]], path: [0, 2, 4, 5], viewed: 5 });
  assert.ok(await evaluate(`(() => {
    const [left, right] = [3, 4].map(id => document.querySelector("#move-tree [data-node='" + id + "']").getBoundingClientRect());
    return left.top === right.top && left.right <= right.left;
  })()`));
  await historyNode(2);
  assert.deepEqual(await historyState(), { rows: [[0], [1, 2], [3, 4]], path: [0, 2, 3], viewed: 2 });
  await click("#next-node");
  assert.equal(await evaluate(viewedNode), "3");
  await historyNode(2);
  await square("g8");
  await square("f6");
  await waitFor(`${viewedNode} === "4"`);
  assert.deepEqual(await historyState(), { rows: [[0], [1, 2], [3, 4], [5]], path: [0, 2, 4, 5], viewed: 4 });
  await click("#first-node");
  assert.deepEqual(await historyState(), { rows: [[0], [1, 2], [3, 4], [5]], path: [0, 2, 4, 5], viewed: 0 });
  await click("#last-node");
  assert.equal(await evaluate(viewedNode), "5");
  await click("#first-node");
  assert.equal(await evaluate('document.getElementById("branch-select").options.length'), 3);
  await click("#live-node");
  assert.deepEqual(await historyState(), { rows: [[0], [1, 2]], path: [0, 1], viewed: 1 });
  assert.match(await evaluate('document.querySelector("#board [data-label=e4]").getAttribute("aria-label")'), /pawn/);
  await click("#first-node");
  await historyNode(2);
  await click("#more-menu summary");
  await click("#copy-position");
  await waitFor('document.querySelector("#board [data-label=d4]").getAttribute("aria-label").includes("pawn")');
  await square("d7");
  await square("d5");
  await waitFor('document.getElementById("ply-number").textContent === "Ply 2"');
  assert.equal(await evaluate('document.querySelectorAll("#local-games button").length'), 2);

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
    send, evaluate, waitFor, click, square, viewedNode, tap, boardBounds, fullscreenControlsCentered,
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
  const mobileBoard = await boardBounds();
  await tap('#board [data-label="e2"]');
  await waitFor('!document.getElementById("cancel-move").hidden');
  assert.deepEqual(await boardBounds(), mobileBoard, "selecting a Chess piece keeps the phone board still");
  await evaluate('document.getElementById("main-area").requestFullscreen = () => Promise.reject(new Error("Fullscreen unavailable"))');
  await click("#fullscreen-toggle");
  await waitFor('document.body.classList.contains("board-fullscreen") && !document.fullscreenElement');
  assert.ok((await boardBounds())[3] > mobileBoard[3], "the in-page fallback expands the phone canvas");
  assert.ok(await fullscreenControlsCentered(), "fullscreen buttons are horizontally centered on mobile");
  await click("#cancel-move");
  assert.equal(await evaluate('document.getElementById("cancel-move").hidden'), true);
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await waitFor('!document.body.classList.contains("board-fullscreen")');
  assert.deepEqual(await boardBounds(), mobileBoard, "canceling the selection keeps the phone board still");
  await click("#previous-node");
  await waitFor(`${viewedNode} === "1" && !document.getElementById("rewind-node").disabled`);
  await click("#fullscreen-toggle");
  await waitFor('document.body.classList.contains("board-fullscreen") && !document.getElementById("fullscreen-rewind").disabled');
  await tap("#fullscreen-rewind");
  await waitFor(`${viewedNode} === "1" && document.getElementById("game-mode").textContent.endsWith("Live")
    && document.getElementById("fullscreen-rewind").disabled`);
  await tap("#exit-fullscreen");
  await waitFor('!document.body.classList.contains("board-fullscreen")');
  await evaluate('delete document.getElementById("main-area").requestFullscreen');
}
