import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { MatchSession } from "../dist/src/match/session.js";
import { sessionParameter } from "../dist/src/match/protocol.js";
import { createBoardsServer } from "../dist/src/server/create.js";

const chrome = process.argv[2] ?? process.env.BOARDS_CHROMIUM;
if (!chrome) throw new Error("Pass the path to Chromium or set BOARDS_CHROMIUM.");
const temp = await realpath(tmpdir());
const profile = await mkdtemp(join(temp, "boards-browser-"));
const service = createBoardsServer({ data: ":memory:" });
let processHandle;
let socket;
let launchFailure;

async function debuggerEndpoint() {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (launchFailure) throw launchFailure;
    if (processHandle.exitCode !== null) throw new Error("Chromium exited before starting its debugger.");
    const file = await readFile(join(profile, "DevToolsActivePort"), "utf8").catch(() => "");
    const port = Number(file.split("\n")[0]);
    if (port) {
      const pages = await fetch(`http://127.0.0.1:${port}/json/list`).then(response => response.json()).catch(() => []);
      const page = pages.find(page => page.type === "page");
      if (page) return page.webSocketDebuggerUrl;
    }
    await delay(50);
  }
  throw new Error("Chromium's debugger did not start.");
}

try {
  service.server.listen(0, "127.0.0.1");
  await once(service.server, "listening");
  processHandle = spawn(chrome, [
    "--headless", "--use-angle=swiftshader", "--enable-unsafe-swiftshader",
    "--remote-debugging-port=0", "--remote-allow-origins=*",
    "--no-first-run", `--user-data-dir=${profile}`, "about:blank",
  ], { windowsHide: true, stdio: "ignore" });
  processHandle.on("error", error => { launchFailure = error; });
  socket = new WebSocket(await debuggerEndpoint());
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let sequence = 0;
  const pending = new Map();
  const exceptions = [];
  let streamRequests = 0;
  let resignationPrompt;
  socket.addEventListener("message", event => {
    const message = JSON.parse(event.data);
    if (message.method === "Runtime.exceptionThrown") {
      exceptions.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
    }
    if (message.method === "Page.javascriptDialogOpening") {
      resignationPrompt = message.params.message;
      void send("Page.handleJavaScriptDialog", { accept: false }).catch(error => { exceptions.push(error.message); });
    }
    if (message.method === "Fetch.requestPaused") {
      const { requestId } = message.params;
      const reply = ++streamRequests === 1 ? send("Fetch.fulfillRequest", { requestId, responseCode: 503 })
        : send("Fetch.continueRequest", { requestId });
      void reply.catch(error => { exceptions.push(error.message); });
    }
    const reply = pending.get(message.id);
    if (reply) {
      pending.delete(message.id);
      reply(message.error, message.result);
    }
  });
  function send(method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      const timeout = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Chromium did not answer ${method}.`));
      }, 5000);
      pending.set(id, (error, result) => {
        clearTimeout(timeout);
        if (error) reject(new Error(error.message));
        else resolve(result);
      });
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }
  async function evaluate(expression, sessionId) {
    const response = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, sessionId);
    if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description ?? expression);
    return response.result.value;
  }
  async function waitFor(expression, sessionId) {
    for (let attempt = 0; attempt < 120; attempt++) {
      if (await evaluate(expression, sessionId)) return;
      await delay(50);
    }
    throw new Error(`Browser condition timed out: ${expression}`);
  }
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
  const boardBounds = () => evaluate(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => {
    const { x, y, width, height } = document.getElementById("board").getBoundingClientRect();
    resolve([x, y, width, height]);
  })))`);
  const fullscreenControlsCentered = () => evaluate(`(() => {
    const controls = document.querySelector(".primary-controls");
    const { left, right } = controls.parentElement.getBoundingClientRect();
    const rows = new Map();
    for (const button of controls.querySelectorAll("button")) {
      const rect = button.getBoundingClientRect();
      if (!rect.height) continue;
      const row = rows.get(rect.top) ?? [rect.left, rect.right];
      rows.set(rect.top, [Math.min(row[0], rect.left), Math.max(row[1], rect.right)]);
    }
    return rows.size > 0 && [...rows.values()].every(([start, end]) =>
      start >= left && end <= right && Math.abs(start + end - left - right) < 2);
  })()`);
  const viewport = (width, height, mobile = false) =>
    send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
  const setupFields = options => evaluate(`(() => {
    for (const [id, value] of Object.entries(${JSON.stringify(options)})) {
      const field = document.getElementById(id);
      field.value = value;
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

  await send("Runtime.enable");
  await send("Page.enable");
  await viewport(1366, 768);
  const origin = `http://127.0.0.1:${service.server.address().port}`;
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

  await viewport(320, 568, true);
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 2 });
  await waitFor("window.innerWidth === 320");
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
  await waitFor(`${viewedNode} === "2" && !document.getElementById("rewind-node").disabled`);
  await click("#fullscreen-toggle");
  await waitFor('document.body.classList.contains("board-fullscreen") && !document.getElementById("fullscreen-rewind").disabled');
  await tap("#fullscreen-rewind");
  await waitFor(`${viewedNode} === "2" && document.getElementById("game-mode").textContent.endsWith("Live")
    && document.getElementById("fullscreen-rewind").disabled`);
  await tap("#exit-fullscreen");
  await waitFor('!document.body.classList.contains("board-fullscreen")');
  await evaluate('delete document.getElementById("main-area").requestFullscreen');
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
  await startGame("go", { "go-preset": "standard", "go-cleg-source": "cublatB(4, 4, 4);" });
  await waitFor('!document.getElementById("setup-dialog").open && document.querySelector("#board .board-vertex")?.style.left && document.querySelectorAll("#board .board-vertex").length === 64');
  const firstVertex = 'document.querySelector("#board .board-vertex").style.left';
  const beforeOrbit = await evaluate(firstVertex);
  const start = await evaluate(`(() => {
    const r = document.querySelector("#board .board-frame").getBoundingClientRect();
    return { x: r.x + r.width / 2, y: Math.floor(r.bottom) - 1 };
  })()`);
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...start });
  await send("Input.dispatchMouseEvent", { type: "mousePressed", ...start, button: "left", buttons: 1, clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: start.x, y: start.y + 4, buttons: 1 });
  await waitFor(`${firstVertex} !== ${JSON.stringify(beforeOrbit)}`);
  const afterThreshold = await evaluate(firstVertex);
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: start.x + 35, y: start.y + 8, buttons: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: start.x + 35, y: start.y + 8, button: "left", clickCount: 1 });
  await waitFor(`${firstVertex} !== ${JSON.stringify(afterThreshold)}`);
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

  await click("#new-game");
  await setupFields({ "go-board-preset": "rect_13_13" });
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
  await waitFor('!document.getElementById("setup-dialog").open && document.querySelectorAll("#board .board-vertex").length === 3');
  for (const [index, [first, second]] of [["V1", "V2"], ["V2", "V3"], ["V3", "V1"]].entries()) {
    await square(first);
    await square(second);
    await waitFor(`document.getElementById("ply-number").textContent === "Ply ${index + 1}"`);
  }
  assert.match(await evaluate('document.getElementById("turn-status").textContent'), /All edges claimed · Blue/);

  await startGame("othello", { "othello-width": "5", "othello-height": "9" });
  assert.equal(await evaluate('document.querySelectorAll("#board .board-vertex").length'), 45);
  await mouseClick("C6");
  await waitFor('document.querySelector("#board [data-label=C5]").getAttribute("aria-label").includes("Black disc")');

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

  await startGame("chess", { "chess-geometry": "hexagonal" });
  assert.equal(await evaluate(clearColor("board")), "240,236,227,255");
  assert.equal(await evaluate('document.getElementById("chess-hex-help").hidden'), false);
  assert.equal(await evaluate('document.querySelectorAll("#board .board-vertex").length'), 91);
  await startGame("quantum-go");
  await mouseClick("A1");
  await mouseClick("C3");
  await mouseClickControl("#fullscreen-toggle");
  await waitFor('document.body.classList.contains("board-fullscreen") && document.getElementById("finish-move").getClientRects().length');
  await click("#finish-move");
  await waitFor('document.querySelector("#board [data-label=A1]").getAttribute("aria-label").includes("black 50%")');
  await click("#exit-fullscreen");
  await waitFor('!document.body.classList.contains("board-fullscreen")');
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

  assert.equal(await evaluate("window.countStorageAccesses()"), 0);
  await send("Page.reload");
  await waitFor('document.querySelectorAll("#board .board-vertex").length === 64 && document.getElementById("game-title").textContent === "Chess"');
  assert.equal(await evaluate('document.getElementById("ply-number").textContent'), "Ply 0");
  assert.equal(await evaluate('document.querySelectorAll("#local-games button").length'), 1);
  assert.equal(await evaluate("window.countStorageAccesses()"), 0);
  assert.equal(await evaluate("window.readLegacySave()"), legacySave);

  const api = (path, body, credentials) => {
    const address = new URL(`/api${path}`, origin);
    if (credentials) address.searchParams.set(sessionParameter, credentials.sessionId);
    const headers = credentials ? { cookie: credentials.cookie } : {};
    return fetch(address, body === undefined ? { headers } : {
      method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
  };
  const password = "browser-smoke-test";
  const register = async name => {
    const result = await api("/register", { name, password });
    assert.equal(result.status, 201);
    const { sessionId } = await result.json();
    return { sessionId, cookie: result.headers.get("set-cookie").split(";")[0] };
  };
  const [host, guest] = await Promise.all([register("test-host"), register("test-guest")]);
  const created = await api("/matches", { config: { game: "chess" }, title: "Online Chess", listed: true, seat: 0 }, host);
  assert.equal(created.status, 201);
  const { id } = await created.json();
  const joined = await api(`/matches/${id}/join`, { seat: 1 }, guest);
  assert.equal(joined.status, 200);
  const { revision } = await joined.json();
  await send("Fetch.enable", { patterns: [{ urlPattern: "*/events?*", resourceType: "EventSource" }] });
  await send("Page.navigate", { url: `${origin}/?match=${id}` });
  await waitFor('document.getElementById("turn-status")?.textContent === "Reconnecting…" && navigator.onLine');
  const played = await api(`/matches/${id}/action`, {
    revision, requestId: "during-outage", action: { kind: "play", decision: [12, 28, 69] },
  }, host);
  assert.equal(played.status, 200);
  await waitFor('document.getElementById("ply-number").textContent === "Ply 1"');
  assert.ok(streamRequests >= 2);

  const signedIn = name => `document.getElementById("connect")?.textContent === ${JSON.stringify(name)}`;
  const online = 'document.getElementById("game-mode")?.textContent.endsWith("Live") && document.getElementById("game-title")?.textContent === "Online Chess"';
  const ply = number => `document.getElementById("ply-number")?.textContent === "Ply ${number}"`;
  const logIn = async (name, sessionId, switchAccount = false) => {
    await click("#connect", sessionId);
    if (switchAccount) await click("#account-switch", sessionId);
    await evaluate(`(() => {
      document.getElementById("account-name").value = ${JSON.stringify(name)};
      document.getElementById("account-password").value = ${JSON.stringify(password)};
      document.getElementById("account-login").click();
    })()`, sessionId);
    await waitFor(`(${signedIn(name)}) && (${online})`, sessionId);
  };
  await logIn("test-host");
  await send("Page.reload");
  await waitFor(`${signedIn("test-host")} && ${online}`);

  const { targetId } = await send("Target.createTarget", { url: "about:blank", newWindow: true });
  const { sessionId: guestWindow } = await send("Target.attachToTarget", { targetId, flatten: true });
  await send("Runtime.enable", {}, guestWindow);
  await send("Page.navigate", { url: `${origin}/?match=${id}` }, guestWindow);
  await waitFor(online, guestWindow);
  assert.ok(await evaluate(signedIn("Connect"), guestWindow));
  // Reproduce the initial selection copied when a window opens from a signed-in tab.
  const storageKey = "boards.online-session";
  const copiedSelection = await evaluate(`sessionStorage.getItem(${JSON.stringify(storageKey)})`);
  await evaluate(`sessionStorage.setItem(${JSON.stringify(storageKey)}, ${JSON.stringify(copiedSelection)})`, guestWindow);
  await send("Page.reload", {}, guestWindow);
  await waitFor(`${signedIn("test-host")} && ${online}`, guestWindow);
  await logIn("test-guest", guestWindow, true);
  await square("e7", guestWindow);
  await square("e5", guestWindow);
  await waitFor(`${signedIn("test-host")} && ${ply(2)}`);
  await square("g1");
  await square("f3");
  await waitFor(`${signedIn("test-guest")} && ${ply(3)}`, guestWindow);
  await click("#connect", guestWindow);
  await click("#account-logout", guestWindow);
  await waitFor(signedIn("Connect"), guestWindow);
  await send("Page.reload");
  await waitFor(`${signedIn("test-host")} && ${online} && ${ply(3)}`);

  await click("#first-node");
  const reviewSquare = 'document.querySelector("#board [data-label=d2]").getAttribute("aria-disabled")';
  assert.equal(await evaluate(reviewSquare), "true");
  const { revision: afterMoves } = await (await api(`/matches/${id}`, undefined, guest)).json();
  const finished = await api(`/matches/${id}/action`, {
    revision: afterMoves, requestId: "finish-match", action: { kind: "resign" },
  }, guest);
  assert.equal(finished.status, 200);
  await waitFor(`${reviewSquare} === "false"`);
  await square("d2");
  await square("d4");
  await waitFor(`${viewedNode} === "5"`);
  await click("#live-node");
  assert.equal(await evaluate(viewedNode), "4");
  await send("Target.closeTarget", { targetId });
  assert.deepEqual(exceptions, []);
  console.log(`Browser smoke passed for ${browserFullscreen ? "native and in-page" : "in-page"} fullscreen, Chess branches, touch Go, overlapping vertices, hex boards, Quantum Go, WebGL recovery, online reconnect, and separate logins in one browser.`);
} finally {
  socket?.close();
  processHandle?.kill();
  await service.close();
  await delay(200);
  const directory = await realpath(profile);
  if (directory.startsWith(temp + sep + "boards-browser-")) {
    await rm(directory, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}
