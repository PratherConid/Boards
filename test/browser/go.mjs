import assert from "node:assert/strict";
import { openLocal } from "./page.mjs";

export async function touch(page) {
  const {
    send, evaluate, waitFor, click, center, boardCenter, clearColor, tap, boardBounds, phone, viewport,
    setupFields, submitSetup,
  } = page;
  await openLocal(page);
  await phone();
  await click("#games-toggle");
  await click("#new-game");
  await setupFields({ "setup-game": "go" });
  assert.equal(await evaluate('document.getElementById("go-board-preset").options.length'), 67);
  assert.equal(await evaluate('document.getElementById("go-board-preset").value'), "rect_9_9");
  await waitFor(`${clearColor("setup-preview-board")} === "229,178,76,255"`);
  assert.ok(await evaluate(`(() => {
    const source = document.getElementById("go-cleg-source");
    source.value = "rectB(7, 7);";
    source.dispatchEvent(new InputEvent("input", { bubbles: true }));
    document.getElementById("setup-form").requestSubmit();
    return document.getElementById("setup-submit").disabled && document.getElementById("setup-dialog").open;
  })()`));
  await waitFor('document.getElementById("setup-preview").textContent.startsWith("49 vertices")');
  await setupFields({ "go-board-preset": "rect_9_9" });
  await waitFor('document.getElementById("setup-preview").textContent.startsWith("81 vertices")');
  await submitSetup();
  await waitFor('!document.getElementById("setup-dialog").open && document.querySelector("#board [data-label=E5]")?.style.left && document.querySelectorAll("#board .board-vertex").length === 81');
  assert.equal(await evaluate(clearColor("board")), "229,178,76,255");
  assert.ok(await evaluate('document.querySelector("#export-sgf")?.dataset.exportFormat === "sgf"'));
  await tap('#board [data-label="E4"]', 3);
  await waitFor('document.querySelector("#board [data-label=E4]").getAttribute("aria-label").includes("Black stone")');
  const beforePinch = await boardCenter("A1");
  const middle = await center("#board canvas");
  await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [
    { x: middle.x - 20, y: middle.y, id: 1 }, { x: middle.x + 20, y: middle.y, id: 2 },
  ] });
  await send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [
    { x: middle.x - 36, y: middle.y, id: 1 }, { x: middle.x + 36, y: middle.y, id: 2 },
  ] });
  await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await boardBounds();
  assert.ok((await boardCenter("A1")).x < beforePinch.x - 10, "pinching changes the mobile Go camera");
  assert.equal(await evaluate('document.getElementById("ply-number").textContent'), "Ply 1");
  await viewport(844, 390, true);
  await waitFor("window.innerWidth === 844");
  assert.ok(await evaluate('document.getElementById("command-input").getBoundingClientRect().bottom <= 392'));

  await click("#games-toggle");
  await click("#new-game");
  await evaluate(`(() => {
    const names = Array.from({ length: 12 }, (_, seat) => "PerspectivePlayer" + seat + "LongSeat");
    const rules = document.getElementById("setup-rules");
    rules.value = JSON.stringify({ seats: names, stones: [{ name: "Black", color: "#282929" }],
      turns: names.map((_, player) => ({ player, stones: [1] })) });
    rules.dispatchEvent(new Event("change"));
    document.getElementById("setup-title").value = "Custom Go with twelve named seats and a long title";
  })()`);
  await submitSetup();
  await waitFor('!document.getElementById("setup-dialog").open && document.querySelectorAll(".seat-roster .seat-chip").length === 12');
  await viewport(480, 320, true);
  await waitFor("window.innerWidth === 480");
  assert.ok(await evaluate('document.getElementById("command-input").getBoundingClientRect().bottom <= 320'));
  await viewport(1366, 768);
  await send("Emulation.setTouchEmulationEnabled", { enabled: false });
  await waitFor("window.innerWidth === 1366");
}

export async function rewind(page) {
  const { evaluate, waitFor, click, square, viewedNode, startGame } = page;
  await openLocal(page);
  await startGame("go", { "go-preset": "three", "go-board-preset": "rect_5_5" });
  await evaluate(`(() => {
    const confirm = window.confirm;
    window.confirm = () => true;
    try { document.getElementById("resign-game").click(); }
    finally { window.confirm = confirm; }
  })()`);
  await waitFor(`${viewedNode} === "2"`);
  await click("#first-node");
  await click("#rewind-node");
  await waitFor(`${viewedNode} === "4" && document.getElementById("turn-status").textContent.includes("White to move")`);
  await square("A1");
  await waitFor(`${viewedNode} === "5" && document.getElementById("game-mode").textContent.endsWith("Live")`);
}

export async function projection(page) {
  const { send, evaluate, waitFor, click, boardCenter, mouseClick, startGame } = page;
  await openLocal(page);
  await startGame("go", { "go-preset": "standard", "go-cleg-source": "cublatB(4, 4, 4);" });
  await waitFor('!document.getElementById("setup-dialog").open && document.querySelector("#board .board-vertex")?.style.left && document.querySelectorAll("#board .board-vertex").length === 64');
  await waitFor('document.activeElement.matches("#board .board-vertex")');
  for (const type of ["keyDown", "keyUp"]) {
    await send("Input.dispatchKeyEvent", { type, key: "ArrowRight", code: "ArrowRight" });
  }
  const focus = 'document.querySelector("#board .board-vertex:focus-visible")?.dataset.label';
  const focusedVertex = await evaluate(focus);
  assert.ok(focusedVertex);
  const firstVertex = 'document.querySelector("#board .board-vertex").getBoundingClientRect().x';
  const beforeOrbit = await evaluate(firstVertex);
  const vertexStyles = 'Array.from(document.querySelectorAll("#board .board-vertex"), node => node.style.cssText)';
  const beforeStyles = await evaluate(vertexStyles);
  const start = await evaluate(`(() => {
    const r = document.querySelector("#board .board-frame").getBoundingClientRect();
    return { x: r.x + r.width / 2, y: Math.floor(r.bottom) - 1 };
  })()`);
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...start });
  await send("Input.dispatchMouseEvent", { type: "mousePressed", ...start, button: "left", buttons: 1, clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: start.x, y: start.y + 4, buttons: 1 });
  await waitFor(`${firstVertex} !== ${JSON.stringify(beforeOrbit)}`);
  assert.equal(await evaluate(focus), focusedVertex, "dragging keeps keyboard focus on the same vertex");
  const afterThreshold = await evaluate(firstVertex);
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: start.x + 35, y: start.y + 8, buttons: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: start.x + 35, y: start.y + 8, button: "left", clickCount: 1 });
  await waitFor(`${firstVertex} !== ${JSON.stringify(afterThreshold)}`);
  assert.deepEqual(await evaluate(vertexStyles), beforeStyles, "orbiting moves the controls together");
  assert.equal(await evaluate(focus), focusedVertex, "releasing the drag preserves the navigation ring");
  assert.equal(await evaluate('document.getElementById("ply-number").textContent'), "Ply 0");
  assert.equal(await evaluate('document.querySelector("#board canvas").dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true }))'), false);

  await startGame("go", { "go-cleg-source": `
    bool keep(number[] p) { return abs(p[0]) + abs(p[2]) == 1; }
    number[][] neighbors(number[] p) { return [[-p[2], 0, -p[0]]]; }
    subHcublatB([[-1, 1], [0, 0], [-1, 1]], keep, neighbors);
  ` });
  const [near, far] = await Promise.all([boardCenter("V4"), boardCenter("V1")]);
  assert.ok(Math.hypot(near.x - far.x, near.y - far.y) < 1, "the two vertices overlap in screen space");
  await mouseClick("V4");
  await waitFor('document.querySelector("#board [data-label=V4]").getAttribute("aria-label").includes("Black stone")');
  assert.match(await evaluate('document.querySelector("#board [data-label=V1]").getAttribute("aria-label")'), /empty/);

  await startGame("go", { "setup-title": "Projection test", "go-cleg-source": "hcubB(4, [2, 2, 2, 2]);" });
  await click("#game-tab-button");
  await click("#board-projection summary");
  const fourthWeight = 'document.querySelector(\'#board-projection [aria-label="Y from board dimension 4"]\')';
  assert.equal(await evaluate('document.querySelectorAll("#board-projection input").length'), 12);
  const beforeProjection = await evaluate('document.querySelector("#board [data-label=V13]").style.top');
  await evaluate(`${fourthWeight}.focus(); ${fourthWeight}.value = "1"`);
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await waitFor(`document.querySelector("#board [data-label=V13]").style.top !== ${JSON.stringify(beforeProjection)}`);
  await mouseClick("V13");
  await waitFor('document.querySelector("#board [data-label=V13]").getAttribute("aria-label").includes("Black stone")');
  await evaluate('[...document.querySelectorAll("#local-games button")].at(-1).click()');
  assert.equal(await evaluate('document.getElementById("board-projection").hidden'), true);
  await evaluate('[...document.querySelectorAll("#local-games button")].find(button => button.textContent.startsWith("Projection test")).click()');
  assert.equal(await evaluate(`${fourthWeight}.value`), "1");
  await click("#reset-projection");
  assert.equal(await evaluate(`${fourthWeight}.value`), "0");
  await click("#history-tab-button");
}

export async function cleg(page) {
  const { evaluate, waitFor, click, setupFields, submitSetup } = page;
  await openLocal(page);
  await click("#new-game");
  await setupFields({ "setup-game": "go", "go-board-preset": "rect_13_13" });
  await waitFor('document.getElementById("setup-preview").textContent.startsWith("169 vertices")');
  assert.equal(await evaluate('document.getElementById("go-cleg-source").value.trim()'), "rectB(13, 13);");
  await setupFields({ "go-cleg-source": "1 + 2;" });
  await waitFor('document.getElementById("setup-error").textContent.includes("must produce an egr")');
  assert.equal(await evaluate('document.getElementById("setup-submit").disabled'), true);
  await setupFields({ "go-cleg-source": 'string message = "GO"; strB(message, "OpenSans-Bold", 12, 12);' });
  await waitFor('!document.getElementById("setup-submit").disabled && document.getElementById("go-board-preset").value === ""');
  const clegVertices = await evaluate('parseInt(document.getElementById("setup-preview").textContent, 10)');
  assert.ok(clegVertices > 10);
  await submitSetup();
  await waitFor(`!document.getElementById("setup-dialog").open && document.querySelectorAll("#board .board-vertex").length === ${clegVertices}`);

  await evaluate(`(() => {
    let seed = 0;
    crypto.getRandomValues = values => {
      if (!(values instanceof Uint32Array) || values.length !== 1) return Crypto.prototype.getRandomValues.call(crypto, values);
      values[0] = seed++;
      return values;
    };
  })()`);
  try {
    for (const vertices of [56, 77]) {
      await click("#new-game");
      if (vertices === 56) await setupFields({ "go-board-preset": "rect_7_7_to_13_13" });
      await waitFor(`document.getElementById("setup-preview").textContent.startsWith("${vertices} vertices")`);
      await submitSetup();
      await waitFor(`!document.getElementById("setup-dialog").open && document.querySelectorAll("#board .board-vertex").length === ${vertices}`);
    }
  } finally {
    await evaluate("delete crypto.getRandomValues");
  }
}
