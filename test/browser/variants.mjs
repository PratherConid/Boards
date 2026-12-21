import assert from "node:assert/strict";
import { standardGoOptions } from "../../dist/src/games/go/config.js";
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
  assert.match(await evaluate('document.getElementById("turn-status").textContent'), /All edges claimed · Blue wins/);
  assert.match(await evaluate('document.querySelector("#board [data-label=V1]").ariaLabel'), /Blue line to V2/);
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
  assert.equal(await evaluate(clearColor("board")), "220,179,92,255");
  await mouseClick("A1");
  await waitFor('document.getElementById("turn-status").textContent.includes("1 in a row · Black wins")');

  await click("#new-game");
  await setupFields({ "setup-game": "chess" });
  assert.deepEqual(await evaluate('Array.from(document.getElementById("chess-start").options, o => o.text)'), ["Chess", "Xiangqi", "Custom"]);
  await setupFields({ "chess-start": "xiangqi" });
  await waitFor('!document.getElementById("chess-xiangqi-help").hidden && document.getElementById("setup-preview").textContent.startsWith("64 squares") && !document.getElementById("setup-submit").disabled');
  assert.equal(await evaluate('document.getElementById("chess-board-preset").value'), "rect_8_8");
  await setupFields({ "chess-board-preset": "rect_9_10" });
  await waitFor('document.getElementById("setup-preview").textContent.startsWith("90 squares")');
  await setupFields({ "chess-start": "custom" });
  await waitFor('document.getElementById("setup-fen").value.startsWith("theagaeht/")');
  assert.equal(await evaluate('document.getElementById("chess-palace-white").value'), "e2");
  assert.equal(await evaluate('document.getElementById("chess-palace-black").value'), "e9");
  await setupFields({ "chess-start": "xiangqi" });
  await submitSetup();
  await waitFor('!document.getElementById("setup-dialog").open && document.querySelector("#board [data-label=b3]")?.style.left');
  assert.ok(await evaluate('document.querySelector("#board [data-label=e1]").getAttribute("aria-label").includes("general")'));
  await click("#game-tab-button");
  await page.activate("#display-preferences summary");
  const style = 'document.querySelector("#display-preferences select")';
  assert.equal(await evaluate(`${style}.labels[0].firstChild.textContent`), "Board style");
  assert.deepEqual(await evaluate(`Array.from(${style}.options, o => o.text)`), ["Chess", "Chinese chess", "Graph"]);
  assert.equal(await evaluate(`${style}.value`), "Chess");
  const setStyle = async name => {
    await evaluate(`${style}.value = ${JSON.stringify(name)}; ${style}.dispatchEvent(new Event("change"))`);
    await page.boardBounds();
  };
  await setStyle("Graph");
  assert.equal(await evaluate('document.getElementById("board-projection").hidden'), false);
  await mouseClick("b3");
  await waitFor('document.querySelector("#board [data-label=b10]").getAttribute("aria-disabled") === "false"');
  await setStyle("Chinese chess");
  assert.equal(await evaluate('document.getElementById("board-projection").hidden'), true);
  assert.match(await evaluate('document.getElementById("game-summary").textContent'), /90 intersections/);
  assert.equal(await evaluate('document.querySelector("#board [data-label=b3]").getAttribute("aria-pressed")'), "true");
  await mouseClick("b10");
  await waitFor('document.querySelector("#board [data-label=b10]").getAttribute("aria-label").includes("cannon")');
  await click("#history-tab-button");
  await click("#new-game");
  await setupFields({ "chess-start": "chess" });
  await waitFor('document.getElementById("setup-preview").textContent.startsWith("90 squares")');
  assert.equal(await evaluate('document.getElementById("chess-board-preset").value'), "rect_9_10");
  await setupFields({ "chess-board-preset": "rect_8_8" });
  await waitFor('document.getElementById("setup-preview").textContent.startsWith("64 squares")');
  assert.equal(await evaluate('document.getElementById("chess-randomized").checked'), false);
  await click("#chess-randomized");
  await waitFor('!document.getElementById("chess-random-options").hidden');
  await click("#chess-randomize");
  assert.equal(await evaluate('document.getElementById("chess-check-attack-on-king").checked'), true);
  assert.equal(await evaluate('document.getElementById("chess-claim-moves").labels[0].textContent'), "Allow Draw Claim After");
  assert.equal(await evaluate('document.getElementById("chess-claim-moves").valueAsNumber'), 50);
  assert.equal(await evaluate('document.getElementById("chess-automatic-moves").valueAsNumber'), 75);
  assert.equal(await evaluate('document.querySelector("#chess-programs legend").textContent'), "Move Rules");
  assert.equal(await evaluate('document.querySelector("#chess-base legend").textContent'), "Base Definitions");
  assert.equal(await evaluate('document.querySelectorAll("#chess-builtins details pre").length'), 13);
  assert.deepEqual(await evaluate('[...document.querySelectorAll("#chess-builtins summary")].map(s => s.textContent)'), [
    "Pawn (P)", "Knight (N)", "Bishop (B)", "Rook (R)", "Queen (Q)", "King (K)",
    "Cannon (C)", "Elephant (E)", "Horse (H)", "General (G)", "Advisor (A)", "Chariot (T)", "Soldier (S)",
  ]);
  assert.equal(await evaluate('document.querySelectorAll("#chess-builtins textarea").length'), 0);
  await click("#chess-base summary");
  assert.ok(await evaluate('document.getElementById("chess-base-default").textContent.includes("turn(A,B,C)")'));
  await setupFields({ "chess-base-definitions": "bad(X)." });
  await waitFor('document.getElementById("setup-error").textContent.includes("Base Definitions")');
  await setupFields({ "chess-base-definitions": "leap(A,T) :- straight(A,B,T)." });
  await click("#chess-add-piece");
  await evaluate(`(() => {
    const box = document.querySelector(".custom-piece");
    box.querySelector(".piece-name").value = "Pawn";
    box.querySelector(".piece-symbol").value = "Z";
    box.querySelector("textarea").dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  await waitFor('document.getElementById("setup-error").textContent.includes("piece name")');
  await click(".custom-piece button");
  await waitFor('!document.getElementById("setup-submit").disabled');
  await setupFields({ "chess-start": "custom" });
  await waitFor('!document.getElementById("setup-fen").disabled');
  assert.equal(await evaluate('document.getElementById("chess-randomized-label").hidden'), true);
  const fen = await evaluate('document.getElementById("setup-fen").value');
  assert.match(fen, /^[rnbqk]{8}\/pppppppp\/8\/8\/8\/8\/PPPPPPPP\/[RNBQK]{8} w - - 0 1$/);
  assert.equal(fen.slice(0, 8).toUpperCase(), fen.split("/").at(-1).slice(0, 8));
  await setupFields({ "chess-cleg-source": "prod(lineB(9),regpolyB(6));", "chess-start": "chess", "chess-randomized": true });
  await waitFor('document.getElementById("setup-preview").textContent.startsWith("54 vertices")');
  await setupFields({ "chess-cleg-source": "trihexB(4);" });
  await waitFor('document.getElementById("setup-preview").textContent.startsWith("61 vertices")');
  assert.equal(await evaluate('document.getElementById("chess-wrap-help").hidden'), true);
  await setupFields({ "chess-start": "custom" });
  await waitFor('!document.getElementById("setup-fen").disabled');
  await setupFields({ "setup-fen": "w Ka1 ka1" });
  await waitFor('document.getElementById("setup-submit").disabled && document.getElementById("setup-error").textContent.includes("a1")');
  await evaluate(`(() => {
    const text = document.getElementById("setup-fen");
    text.value = "w Ka1 ka3 qd2";
    text.dispatchEvent(new InputEvent("input", { bubbles: true }));
  })()`);
  await submitSetup();
  await waitFor('!document.getElementById("setup-dialog").open && document.getElementById("turn-status").textContent.includes("Stalemate")');
  await startGame("chess", { "chess-cleg-source": "trihexB(2);", "chess-start": "chess", "chess-randomized": false });
  await waitFor('document.getElementById("turn-status").textContent.includes("Checkmate")');
  assert.equal(await evaluate('document.getElementById("ply-number").textContent'), "Ply 0");
  await startGame("chess", { "chess-board-preset": "trihex_5" });
  assert.equal(await evaluate(clearColor("board")), "240,236,227,255");
  assert.deepEqual(await evaluate(`Array.from(${style}.options, o => o.text)`), ["Graph"]);
  assert.equal(await evaluate('document.getElementById("chess-hex-help").hidden'), false);
  assert.equal(await evaluate('document.querySelectorAll("#board .board-vertex").length'), 91);

  await click("#new-game");
  await setupFields({ "chess-board-preset": "rect_8_8", "chess-start": "custom" });
  await waitFor('!document.getElementById("setup-fen").disabled');
  await setupFields({ "setup-fen": "7k/8/n7/8/P7/8/C7/4EH1K w - - 0 1", "chess-base-definitions": "" });
  await submitSetup();
  await waitFor('!document.getElementById("setup-dialog").open && document.querySelector("#board [data-label=a2]")?.style.left');
  for (const [cell, kind] of [["a2", "cannon"], ["e1", "elephant"], ["f1", "horse"]]) {
    assert.ok(await evaluate(`document.querySelector("#board [data-label=${cell}]").getAttribute("aria-label").includes("${kind}")`));
  }
  await mouseClick("a2");
  await mouseClick("a6");
  await waitFor('document.querySelector("#board [data-label=a6]").getAttribute("aria-label").includes("cannon")');
  await click("#new-game");
  await setupFields({ "chess-start": "chess", "chess-claim-moves": 1, "chess-automatic-moves": 1 });
  await submitSetup();
  await waitFor('!document.getElementById("setup-dialog").open && document.querySelector("#board [data-label=b1]")?.style.left');
  await mouseClick("b1");
  await mouseClick("c3");
  await waitFor('document.getElementById("ply-number").textContent === "Ply 1"');
  assert.match(await evaluate('document.querySelector("#board [data-label=c3]").getAttribute("aria-label")'), /knight/i);
  await mouseClick("b8");
  await mouseClick("c6");
  await waitFor('document.getElementById("turn-status").textContent.includes("1 move per player")');
  await click("#new-game");
  await setupFields({ "chess-cleg-source": "rectB(3,3);", "chess-start": "chess" });
  await waitFor('document.getElementById("setup-submit").disabled && document.getElementById("setup-error").textContent.includes("16 vertices")');
  await setupFields({ "chess-cleg-source": "cublatB(4,4,4);" });
  await waitFor('!document.getElementById("setup-submit").disabled && document.getElementById("setup-preview").textContent.startsWith("64 ")');
  assert.equal(await evaluate('document.getElementById("chess-start").value'), "chess");
  await setupFields({ "chess-start": "custom" });
  await waitFor('document.getElementById("setup-fen").value.includes("QV")');
  await setupFields({ "chess-cleg-source": "lineB(9);", "chess-start": "chess", "chess-randomized": true });
  await waitFor('document.getElementById("setup-submit").disabled && document.getElementById("setup-error").textContent.includes("16 vertices")');
  await setupFields({ "chess-start": "custom" });
  await waitFor('document.getElementById("setup-fen").value.includes("V9")');
  await setupFields({ "setup-fen": "w KV1 RV2 PV5 kV9" });
  await submitSetup();
  await waitFor('document.querySelector("#board [data-label=V2]")?.style.left');
  await mouseClick("V2");
  await mouseClick("V4");
  await waitFor('document.getElementById("ply-number").textContent === "Ply 1"');
  await click("#new-game");
  await setupFields({ "setup-fen": "w KV1 kV2" });
  await waitFor('document.getElementById("setup-error").textContent.includes("cannot be in check")');
  await setupFields({ "chess-check-attack-on-king": false });
  await submitSetup();
  await waitFor('!document.getElementById("setup-dialog").open && document.querySelector("#board [data-label=V1]")?.style.left');
  await mouseClick("V1");
  await mouseClick("V2");
  await waitFor('document.getElementById("turn-status").textContent.includes("King captured")');
  await click("#new-game");
  await setupFields({ "setup-game": "amazons" });
  await waitFor('document.getElementById("setup-preview").textContent.startsWith("100 squares")');
  await setupFields({ "amazons-board-preset": "trihex_5" });
  await waitFor('document.getElementById("setup-preview").textContent.startsWith("91 cells")');
  assert.equal(await evaluate('document.getElementById("amazons-start").value'), "randomized");
  assert.equal(await evaluate('document.querySelector("#amazons-start option[value=ordinary]")'), null);
  await setupFields({ "amazons-cleg-source": "lineB(7);" });
  await waitFor('document.getElementById("setup-error").textContent.includes("8 cells")');
  await setupFields({ "amazons-start": "custom" });
  await waitFor('document.getElementById("amazons-position").value.includes("V7")');
  await click("#amazons-programs > summary");
  assert.deepEqual(await evaluate('[...document.querySelectorAll("#amazons-program-name option")].map(o => o.text)'), ["Base Definitions", "Queen"]);
  await setupFields({ "amazons-program-name": "queen", "amazons-program-queen": "bad(X)." });
  await waitFor('document.getElementById("setup-submit").disabled && document.getElementById("setup-error").textContent.includes("Queen")');
  await click("#amazons-reset-program");
  await setupFields({ "amazons-position": "w QV1 qV7 XV5" });
  await submitSetup();
  await waitFor('!document.getElementById("setup-dialog").open && document.querySelector("#board [data-label=V1]")?.style.left');
  for (const cell of ["V1", "V3", "V1"]) await mouseClick(cell);
  await waitFor('document.querySelector("#board [data-label=V1]").getAttribute("aria-label").includes("blocked by an arrow")');
  await startGame("quantum-go");
  assert.equal(await evaluate(clearColor("board")), "220,179,92,255");
  assert.equal(await evaluate('document.getElementById("quantum-same-color").checked'), true);
  assert.equal(await evaluate('document.getElementById("quantum-autocollapse").checked'), true);
  assert.equal(await evaluate('document.getElementById("finish-move").textContent'), "Pass");
  await mouseClick("A1");
  await waitFor('!document.getElementById("finish-move").hidden && document.getElementById("finish-move").textContent === "Finish"');
  await evaluate('document.getElementById("command-input").value = "pass"; document.getElementById("command-form").requestSubmit()');
  await waitFor('document.getElementById("command-output").textContent === "Passing is unavailable."');
  await mouseClick("C3");
  await mouseClickControl("#focused-toggle");
  await waitFor('document.body.classList.contains("focused-mode") && document.getElementById("finish-move").getClientRects().length');
  await click("#finish-move");
  await waitFor('document.querySelector("#board [data-label=A1]").getAttribute("aria-label").includes("Color 1 entangled group 1")');
  await click("#exit-focused");
  await waitFor('!document.body.classList.contains("focused-mode")');
  await page.boardBounds(); // Wait for the canvas and picking targets to resize together.
  await mouseClick("E5");
  await waitFor('document.querySelector("#board [data-label=B1]").getAttribute("aria-disabled") === "true"');
  await click("#cancel-move");
  await mouseClick("B1");
  await waitFor('document.getElementById("turn-status").textContent.includes("keep in group 1")');
  assert.match(await evaluate('document.querySelector("#board [data-label=B1]").getAttribute("aria-label")'), /Color 2 stone/);
  await mouseClick("A1");
  await waitFor('document.querySelector("#board [data-label=A1]").getAttribute("aria-label").includes("Color 1 stone")');
  // Black touches the fixed Black stone at A1, away from White at B1.
  await mouseClick("A2");
  await waitFor('document.querySelector("#board [data-label=A2]").getAttribute("aria-label").includes("Color 1 stone")');

  await startGame("quantum-go", {
    "quantum-autocollapse": false,
    "quantum-resolution": "random", "quantum-failure": "keep", "quantum-order": "mover-first",
  });
  for (const pair of [["A1", "C1"], ["A2", "C2"]]) {
    for (const site of pair) await mouseClick(site);
    await click("#finish-move");
  }
  // Either White survivor touches Black, so both groups must resolve automatically.
  await waitFor('document.querySelectorAll("#board .board-vertex[aria-label$=stone]").length === 2');
  assert.match(await evaluate(`document.querySelector('#move-tree [data-node="3"]').textContent`), /Seat 2 keeps/);

  await startGame("quantum-go", { "quantum-group-sizes": "1, 4", "quantum-resolution": "owner", "quantum-autocollapse": true });
  for (const site of ["A1", "C1", "A3", "C3"]) await mouseClick(site);
  await waitFor('document.querySelectorAll("#board [aria-label*=entangled]").length === 4');
  await mouseClick("B1");
  await waitFor('document.getElementById("turn-status").textContent.includes("keep in group 1")');
  await mouseClick("A1");
  await waitFor('document.querySelector("#board [data-label=B1]").getAttribute("aria-label").includes("Color 2 stone")');
  assert.equal(await evaluate('document.querySelectorAll("#board [aria-label*=entangled]").length'), 0);

  await startGame("quantum-go", {
    "quantum-go-board-preset": "rect_3_3", "quantum-group-sizes": "1", "quantum-failure": "retry",
  });
  for (const site of ["B1", "C3", "A2", "A1"]) await mouseClick(site);
  await waitFor('/Seat 2 to move.*Suicide.*try again/i.test(document.getElementById("turn-status").textContent)');
  assert.equal(await evaluate('document.getElementById("ply-number").textContent'), "Ply 3");
  await mouseClick("C2");
  await waitFor('document.querySelector("#board [data-label=C2]").getAttribute("aria-label").includes("Color 2 stone")');
}

export async function webgl(page) {
  const { evaluate, waitFor, mouseClick, startGame, send, boardCenter, boardBounds } = page;
  await openLocal(page);
  await startGame("hex", { "hex-size": 30 });
  assert.equal(await evaluate('document.querySelectorAll("#board .board-vertex").length'), 900);
  const contextStatus = 'document.querySelector("#board .board-status").hidden';
  await evaluate(`(() => {
    window.boardContext = document.querySelector("#board canvas").getContext("webgl2").getExtension("WEBGL_lose_context");
    window.boardContext.loseContext();
  })()`);
  await waitFor(`!(${contextStatus})`);
  await evaluate("window.boardContext.restoreContext()");
  await waitFor(contextStatus);
  await mouseClick("AD30");
  await waitFor('document.querySelector("#board [data-label=AD30]").getAttribute("aria-label").includes("Red stone")');

  await startGame("quantum-go", { "quantum-go-board-preset": "rect_5_5", "quantum-group-sizes": "2" });
  assert.equal(await evaluate('document.querySelectorAll("#board .board-vertex").length'), 25);
  for (const site of ["A3", "C3", "C2"]) await mouseClick(site);
  await waitFor('document.getElementById("turn-status").textContent.includes("keep in group 1")');
  await boardBounds();
  // The center vertex stays at the same depth through a half-turn. Its number
  // should look identical when viewed from the other side of the board.
  const { x, y } = await boardCenter("C3");
  const face = async () => (await send("Page.captureScreenshot", {
    clip: { x: Math.round(x) - 14, y: Math.round(y) - 14, width: 28, height: 28, scale: 1 },
  })).data;
  const before = await face();
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: x + 600, y, buttons: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: x + 600, y, button: "left", clickCount: 1 });
  await boardBounds();
  assert.ok((await boardCenter("A3")).x > x);
  assert.ok(await face() === before, "the group number stays upright after rotation");
  await mouseClick("C3");
  await waitFor('document.querySelector("#board [data-label=C3]").getAttribute("aria-label").includes("Color 1 stone")');

  await startGame("quantum-go", { "quantum-go-cleg-source": "cublatB(3, 3, 3);" });
  assert.equal(await evaluate('document.querySelectorAll("#board .board-vertex").length'), 27);
  for (const site of ["V19", "V27", "V20"]) await mouseClick(site);
  await waitFor('document.getElementById("turn-status").textContent.includes("keep in group 1")');
  await mouseClick("V19");
  await waitFor('document.querySelector("#board [data-label=V19]").getAttribute("aria-label").includes("Color 1 stone")');

  // Reversing this projection swaps the order of two identical stones in depth
  // while preserving the picture. Compare the strip crossing their overlap.
  await startGame("go", {
    "go-cleg-source": "cublatB(1,1,2);",
    "setup-rules": JSON.stringify({ ...standardGoOptions(), setup: [1, 1] }),
  });
  await page.activate("#game-tab-button");
  await page.activate("#board-projection summary");
  const overlap = async sign => {
    await evaluate(`for (const [axis, value] of [["X", ${.5 * sign}], ["Z", ${sign}]]) {
      const input = document.querySelector('#board-projection [aria-label="' + axis + ' from board dimension 3"]');
      input.value = value;
      input.dispatchEvent(new Event("change"));
    }`);
    await boardBounds();
    const a = await boardCenter("V1"), b = await boardCenter("V2");
    const clip = {
      x: Math.ceil(Math.min(a.x, b.x)), y: Math.round(a.y) - 9,
      width: Math.floor(Math.abs(b.x - a.x)), height: 18, scale: 1,
    };
    return (await send("Page.captureScreenshot", { clip })).data;
  };
  assert.ok(await overlap(1) === await overlap(-1), "a billboard edge blends with the stone behind it");
}
