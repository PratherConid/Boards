import assert from "node:assert/strict";
import { openLocal } from "./page.mjs";

export async function dots(page) {
  const { evaluate, waitFor, click, mouseClick, setupFields, submitSetup } = page;
  await openLocal(page);
  await click("#new-game");
  await setupFields({ "setup-game": "dots" });
  await waitFor('document.getElementById("setup-preview").textContent === "25 vertices · 2 seats · 16 claimable shapes"');
  await setupFields({ "dots-board-preset": "rect_3_3" });
  await waitFor('document.getElementById("setup-preview").textContent === "9 vertices · 2 seats · 4 claimable shapes"');
  await setupFields({ "dots-cleg-source": "triB(2);" });
  await waitFor('document.getElementById("setup-error").textContent.includes("no claimable faces")');
  await setupFields({ "dots-shape-selector": "(all tri)" });
  await waitFor('document.getElementById("setup-preview").textContent.endsWith("1 claimable shape")');
  await submitSetup();
  await waitFor('!document.getElementById("setup-dialog").open && document.querySelector("#board [data-label=V1]")?.style.left');
  assert.equal(await evaluate('document.querySelectorAll("#board .board-vertex").length'), 3);
  for (const [index, [first, second]] of [["V1", "V2"], ["V2", "V3"], ["V3", "V1"]].entries()) {
    await mouseClick(first);
    await mouseClick(second);
    await waitFor(`document.getElementById("ply-number").textContent === "Ply ${index + 1}"`);
  }
  assert.match(await evaluate('document.getElementById("turn-status").textContent'), /All edges claimed · Blue/);
}

export async function variants(page) {
  const {
    evaluate, waitFor, click, clearColor, mouseClickControl, mouseClick, setupFields, submitSetup,
    startGame,
  } = page;
  await openLocal(page);
  await startGame("othello", { "othello-width": "5", "othello-height": "9" });
  assert.equal(await evaluate('document.querySelectorAll("#board .board-vertex").length'), 45);
  await waitFor('document.activeElement.matches("#board .board-vertex")');
  // Warm up the optional keyboard ring before counting resources.
  for (const type of ["keyDown", "keyUp"]) {
    await page.send("Input.dispatchKeyEvent", { type, key: "ArrowRight", code: "ArrowRight" });
  }
  await page.boardBounds();
  // The opening already has both discs and move markers. Playing a disc grows
  // the instance data and animates a flip without needing a new mesh or VAO.
  await evaluate(`(() => {
    const gl = document.querySelector("#board canvas").getContext("webgl2");
    const calls = window.boardCalls = {};
    for (const name of ["createBuffer", "deleteBuffer", "createVertexArray", "deleteVertexArray", "bufferSubData"]) {
      const original = gl[name];
      calls[name] = 0;
      gl[name] = function (...args) { calls[name]++; return original.apply(this, args); };
    }
  })()`);
  await mouseClick("C6");
  await waitFor('document.querySelector("#board [data-label=C5]").getAttribute("aria-label").includes("Black disc")');
  await waitFor("window.boardCalls.bufferSubData > 0");
  await page.boardBounds();
  const allocations = await evaluate(`(() => {
    const gl = document.querySelector("#board canvas").getContext("webgl2");
    for (const name of Object.keys(window.boardCalls)) delete gl[name];
    const { bufferSubData, ...allocations } = window.boardCalls;
    delete window.boardCalls;
    return allocations;
  })()`);
  assert.deepEqual(allocations, { createBuffer: 0, deleteBuffer: 0, createVertexArray: 0, deleteVertexArray: 0 });

  await click("#new-game");
  await setupFields({ "setup-game": "checkers" });
  assert.deepEqual(await evaluate('[...document.querySelectorAll("#checkers-variant option:not(:disabled)")].map(option => option.value)'), ["english", "international"]);
  await waitFor('document.getElementById("setup-preview").textContent.startsWith("64 squares")');
  await setupFields({ "checkers-variant": "international" });
  await waitFor('document.getElementById("setup-preview").textContent.startsWith("100 squares")');
  await setupFields({ "checkers-width": "6", "checkers-height": "8" });
  await waitFor('document.getElementById("setup-preview").textContent.startsWith("48 squares")');
  await submitSetup();
  await waitFor('!document.getElementById("setup-dialog").open && document.querySelector("#board [data-label=b4]")?.style.left && document.querySelectorAll("#board .board-vertex").length === 48');
  await mouseClick("a3");
  await mouseClick("b4");
  await waitFor('document.querySelector("#board [data-label=b4]").getAttribute("aria-label").includes("White disc")');

  for (const color of ["Black", "White"]) {
    await startGame("gomoku", { "gomoku-variant": "swap2" });
    for (const vertex of ["A1", "B1", "C1"]) await mouseClick(vertex);
    await evaluate(`[...document.querySelectorAll("#move-options button")].find(b => b.textContent === "Play ${color}").click()`);
    await waitFor('document.getElementById("ply-number").textContent === "Ply 2"');
    assert.equal(await evaluate('document.querySelector("#board [data-label=A1]").getAttribute("aria-label")'), "A1, Black stone");
    assert.equal(await evaluate('document.querySelector("#board [data-label=B1]").getAttribute("aria-label")'), "B1, White stone");
  }

  await click("#new-game");
  await setupFields({ "setup-game": "gomoku", "gomoku-variant": "freestyle", "gomoku-win-length": "0" });
  await waitFor('document.getElementById("setup-submit").disabled && document.getElementById("setup-error").textContent.includes("positive integer")');
  await setupFields({ "gomoku-win-length": "1" });
  await submitSetup();
  await waitFor('!document.getElementById("setup-dialog").open && document.querySelector("#board [data-label=A1]")?.style.left');
  await mouseClick("A1");
  await waitFor('document.getElementById("turn-status").textContent.includes("1 in a row · Black")');

  await startGame("chess", { "chess-geometry": "hexagonal" });
  assert.equal(await evaluate(clearColor("board")), "240,236,227,255");
  assert.equal(await evaluate('document.getElementById("chess-hex-help").hidden'), false);
  assert.equal(await evaluate('document.querySelectorAll("#board .board-vertex").length'), 91);
  await startGame("quantum-go");
  await mouseClick("A1");
  await mouseClick("C3");
  await mouseClickControl("#focused-toggle");
  await waitFor('document.body.classList.contains("focused-mode") && document.getElementById("finish-move").getClientRects().length');
  await click("#finish-move");
  await waitFor('document.querySelector("#board [data-label=A1]").getAttribute("aria-label").includes("black 50%")');
  await click("#exit-focused");
  await waitFor('!document.body.classList.contains("focused-mode")');
}

export async function webgl(page) {
  const { evaluate, waitFor, mouseClick, startGame } = page;
  await openLocal(page);
  await startGame("hex");
  const contextStatus = 'document.querySelector("#board .board-status").hidden';
  await evaluate(`(() => {
    window.boardContext = document.querySelector("#board canvas").getContext("webgl2").getExtension("WEBGL_lose_context");
    window.boardContext.loseContext();
  })()`);
  await waitFor(`!(${contextStatus})`);
  await evaluate("window.boardContext.restoreContext()");
  await waitFor(contextStatus);
  await mouseClick("A1");
  await waitFor('document.querySelector("#board [data-label=A1]").getAttribute("aria-label").includes("Red stone")');
}
