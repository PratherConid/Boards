import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { openLocal } from "./page.mjs";

async function checkScoringGenerator({ click, evaluate, setupFields, waitFor }) {
  const scoring = 'JSON.parse(document.getElementById("setup-rules").value).scoring';
  const owners = 'Array.from(document.querySelectorAll("#go-owners input"), input => input.checked)';
  await click("#go-stone-editor > summary");
  await click("#go-scoring-generator > summary");
  await waitFor(`(${owners}).length === 4`);
  assert.deepEqual(await evaluate(owners), [true, false, false, true]);
  await waitFor('!document.getElementById("setup-submit").disabled');
  assert.ok(await evaluate('document.getElementById("setup-dialog").scrollWidth <= document.getElementById("setup-dialog").clientWidth'));
  const area = await evaluate(scoring);
  await click("#go-stones > fieldset:first-child summary");
  const cells = 'Array.from(document.querySelectorAll("#go-stones > fieldset:first-child .go-scoring input"), input => input.valueAsNumber)';
  await waitFor(`(${cells}).length === 8`);
  const generatorHeight = 'document.getElementById("go-scoring-generator").offsetHeight';
  const before = await evaluate(generatorHeight);
  await setupFields({ "go-scoring-method": "captureonly" });
  await click('#go-owners input[aria-label="Seat 2 owns color 1"]');
  assert.deepEqual(await evaluate(scoring), area, "draft changes wait for the button");
  assert.equal(await evaluate('document.getElementById("setup-submit").disabled'), false, "draft choices keep the current game ready");
  await click("#go-generate-scoring");
  assert.equal(await evaluate(generatorHeight), before, "confirming a scoring change keeps the layout stable");
  assert.deepEqual(await evaluate(scoring + "[0]"), {
    territory: [0, 0], stones: [0, 0], captures: [[0, 1], [1, 0]],
  });
  assert.deepEqual(await evaluate(cells), [0, 0, 0, 0, 0, 1, 1, 0]);
  assert.ok(await evaluate('document.querySelector("#go-stones > fieldset:first-child details").open'));
  await setupFields({ "go-preset": "four-two-ply" });
  assert.deepEqual(await evaluate(owners), [true, false, false, true, false, true, true, false]);
  assert.deepEqual(await evaluate(scoring + ".map(row => row.captures[0])"), [[0, 1], [1, 0], [1, 0], [0, 1]]);
  await setupFields({ "go-preset": "four-alt-two-ply" });
  assert.deepEqual(await evaluate(owners), [true, false, true, false, false, true, false, true]);
  assert.deepEqual(await evaluate(scoring + ".map(row => row.captures[0])"), [[0, 1], [0, 1], [1, 0], [1, 0]]);
  assert.equal(await evaluate('document.getElementById("go-scoring-method").value'), "captureonly");
  await click("#go-stones > fieldset:first-child button");
  assert.deepEqual(await evaluate(owners), [true, false, false, true, false, true]);
  await setupFields({ "go-scoring-method": "area", "go-preset": "standard" });
  assert.deepEqual(await evaluate(scoring), area);
  await click("#go-scoring-generator > summary");
  await click("#go-stone-editor > summary");
}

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
  const selectedRules = `[document.getElementById("go-preset").selectedOptions[0].text,
    document.getElementById("go-ko").value, document.getElementById("go-komi").value,
    document.getElementById("go-suicide").checked]`;
  assert.deepEqual(await evaluate(selectedRules), ["Go", "situational", "0, 7.5", false]);
  await checkScoringGenerator(page);
  const files = readdirSync(new URL("../../public/board_presets/", import.meta.url)).filter(name => name.endsWith(".cleg"));
  const presets = await evaluate('Array.from(document.getElementById("go-board-preset").options, o => o.value)');
  assert.deepEqual(presets.sort(), ["", ...files.map(name => name.slice(0, -5))].sort());
  assert.equal(await evaluate('document.getElementById("go-board-preset").value'), "rect_9_9");
  await waitFor(`${clearColor("setup-preview-board")} === "220,179,92,255"`);
  assert.ok(await evaluate('document.getElementById("setup-dialog").scrollWidth <= document.getElementById("setup-dialog").clientWidth'));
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
  assert.equal(await evaluate(clearColor("board")), "220,179,92,255");
  assert.ok(await evaluate('document.querySelector("#export-sgf")?.dataset.exportFormat === "sgf"'));
  const initialBoard = await boardBounds();
  await evaluate('document.getElementById("command-input").value = "moves"; document.getElementById("command-form").requestSubmit()');
  assert.ok(await evaluate('document.getElementById("command-output").scrollHeight > document.getElementById("command-output").clientHeight'));
  assert.deepEqual(await boardBounds(), initialBoard, "long command output scrolls within its own space");
  await tap('#board [data-label="E4"]', 3);
  await waitFor('document.querySelector("#board [data-label=E4]").getAttribute("aria-label").includes("Color 1 stone")');
  assert.deepEqual(await boardBounds(), initialBoard, "updating scores and the active player keeps the board still");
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
  assert.ok(await evaluate('document.querySelector("label:has(> #go-plies) + label > #go-seat-count")?.checkVisibility()'));
  await click("#go-stone-editor > summary");
  await waitFor('document.querySelectorAll("#go-stones > fieldset").length === 2');
  const initialRules = await evaluate('document.getElementById("setup-rules").value');
  await setupFields({ "setup-rules": JSON.stringify({ ...JSON.parse(initialRules), scoring: [{}] }) });
  assert.match(await evaluate('document.getElementById("go-stone-error").textContent'), /color 1/);
  await setupFields({ "setup-rules": initialRules });
  await click("#go-stones > fieldset:first-child summary");
  const weights = '#go-stones > fieldset:first-child .go-scoring';
  await waitFor(`document.querySelector("${weights} input")`);
  assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll("${weights} input"), el => el.valueAsNumber)`),
    [1, 0, 1, 0, 0, 0, 0, 0]);
  await evaluate(`(() => {
    const cells = document.querySelectorAll("${weights} input");
    for (const [index, value] of [[1, -0.5], [4, 2.25]]) {
      cells[index].value = value;
      cells[index].dispatchEvent(new Event("change"));
    }
  })()`);
  assert.deepEqual(await evaluate('JSON.parse(document.getElementById("setup-rules").value).scoring[0]'),
    { territory: [1, -0.5], stones: [1, 0], captures: [[2.25, 0], [0, 0]] });
  await click("#go-add-stone");
  assert.deepEqual(await evaluate('[...document.querySelectorAll("#go-stones > fieldset > legend")].map(item => item.textContent)'), ["1", "2", "3"]);
  assert.equal(await evaluate('document.querySelectorAll("#go-stones input:not([type])").length'), 0);
  await click("#go-stones > fieldset:last-child button");
  await setupFields({ "go-seat-count": 12, "setup-title": "Custom Go with twelve seats and a long title" });
  assert.equal(await evaluate('document.querySelectorAll("#go-stones .go-scoring").length'), 0);
  await click("#go-stones > fieldset:first-child summary");
  await waitFor(`document.querySelector("${weights} input")`);
  assert.equal(await evaluate(`document.querySelectorAll("${weights} input").length`), 12 * (2 + 12));
  await click("#go-turn-editor > summary");
  await waitFor('document.querySelector("#go-turns input[type=number]")?.max === "12"');
  await evaluate(`(() => {
    const color = document.querySelector("#go-stones input[type=color]");
    color.value = "#ff00cc";
    color.dispatchEvent(new Event("change"));
    const seat = document.querySelector("#go-turns input[type=number]");
    seat.value = "12";
    seat.dispatchEvent(new Event("change"));
  })()`);
  await submitSetup();
  await waitFor('!document.getElementById("setup-dialog").open && document.querySelectorAll(".seat-roster tbody tr").length === 12');
  assert.match(await evaluate('document.getElementById("turn-status").textContent'), /Seat 12 to move/);
  await viewport(480, 320, true);
  await waitFor("window.innerWidth === 480");
  await page.square("E4");
  await waitFor(`${page.viewedNode} === "1"`);
  const marker = 'document.querySelector("#move-tree [aria-current=step] .tree-marker")';
  assert.equal(await evaluate(`${marker}.parentElement.textContent`), "⬤(1) · E4");
  assert.equal(await evaluate(`getComputedStyle(${marker}.firstElementChild).color`), "rgb(255, 0, 204)");
  assert.ok(await evaluate('document.getElementById("command-input").getBoundingClientRect().bottom <= 320'));
  await viewport(1366, 768);
  await send("Emulation.setTouchEmulationEnabled", { enabled: false });
  await waitFor("window.innerWidth === 1366");
}

export async function localHistory(page) {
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
  assert.ok(await evaluate('document.getElementById("rewind-node").hidden'));
  await evaluate('document.getElementById("command-input").value = "rewind"; document.getElementById("command-form").requestSubmit()');
  await waitFor('document.getElementById("command-output").textContent.includes("only available in online games")');
  await square("A1");
  await waitFor('document.getElementById("game-mode").textContent.endsWith("Variation")');
  await click("#live-node");
  await waitFor(`${viewedNode} === "2" && document.getElementById("turn-status").textContent.includes("Seat 2 to move")`);

  const rules = {
    seatCount: 2, stones: ["#113366", "#eecc99"],
    scoring: [
      { territory: [1, 1], stones: [1, 1], captures: [[0, 0], [0, 0]] },
      { territory: [0, 0], stones: [0, 0], captures: [[0, 0], [0, 0]] },
    ],
    turns: [{ player: 0, stones: [1, 2], protected: [1], friendly: [2] },
      { player: 0, stones: [1, 2] }, { player: 1, stones: [1] }],
    playerLimits: [[1, null], [null, null]], globalLimits: [2, null],
  };
  const program = "rectB(5,\n  5);";
  await startGame("go", { "go-cleg-source": program, "setup-rules": JSON.stringify(rules), "setup-title": "Review test" });
  await click("#game-tab-button");
  assert.equal(await evaluate('document.querySelector("#game-summary h3").textContent'), "Game · Go");
  assert.deepEqual(await evaluate('Array.from(document.querySelectorAll(".seat-roster tr > :nth-child(3):not([hidden])"), el => el.textContent)'),
    ["Captures", "0", "0"]);
  assert.equal(await evaluate('document.querySelector("#game-title").textContent'), "Review test");
  assert.doesNotMatch(await evaluate('document.querySelector("#game-summary").textContent'), /Review test/);
  const openSections = 'document.querySelectorAll("#game-summary details[open]").length';
  assert.equal(await evaluate(openSections), 0);
  assert.deepEqual(await evaluate('Array.from(document.querySelectorAll("#game-summary summary"), el => el.textContent)'),
    ["Board · 25 vertices", "Turn cycle", "Stone colors", "Scoring", "Scoring"]);
  await click(".game-setup summary");
  assert.equal(await evaluate('document.querySelector(".board-program").textContent'), program);
  await click(".go-status details:first-child summary");
  await click(".go-status details:last-child summary");
  const choices = 'Array.from(document.querySelectorAll("#turn-status .go-stone"), item => item.ariaLabel)';
  const active = 'document.querySelector(".go-schedule [aria-current=step]")';
  const counts = 'Array.from(document.querySelectorAll(".go-color:first-of-type dd"), item => item.textContent)';
  assert.deepEqual(await evaluate(choices), ["Color 1", "Color 2"]);
  assert.match(await evaluate(`${active}.textContent`), /Protected⬤\(1\)Friendly⬤\(2\)/);
  assert.match(await evaluate('document.querySelector(".go-color").textContent'), /Scores for Seat 1, Seat 2/);
  await click(".go-color summary");
  await waitFor('document.querySelector(".go-color .go-scoring")');
  assert.deepEqual(await evaluate('Array.from(document.querySelectorAll(".go-color .go-scoring td"), el => Number(el.textContent))'),
    [1, 1, 1, 1, 0, 0, 0, 0]);
  await click(".go-color summary");
  await square("A1");
  await click("#move-options button");
  await waitFor(`${viewedNode} === "1"`);
  assert.equal(await evaluate(openSections), 3, "playing preserves the expanded sections");
  assert.ok(await evaluate(`${active}.matches("li:nth-child(2)")`), "same player, next turn");
  assert.deepEqual(await evaluate(choices), ["Color 2"]);
  assert.deepEqual(await evaluate(counts), ["1", "24", "0", "0", "1 / 2", "1 / 1", "0 / ∞"]);
  await click("#first-node");
  assert.equal(await evaluate(openSections), 3, "review preserves the expanded sections");
  assert.deepEqual(await evaluate(choices), ["Color 1", "Color 2"]);
  assert.deepEqual(await evaluate(counts), ["0", "0", "0", "0", "0 / 2", "0 / 1", "0 / ∞"]);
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
    const r = document.querySelector("#board canvas").getBoundingClientRect();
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
  await waitFor('document.querySelector("#board [data-label=V4]").getAttribute("aria-label").includes("Color 1 stone")');
  assert.match(await evaluate('document.querySelector("#board [data-label=V1]").getAttribute("aria-label")'), /empty/);

  await startGame("go", { "setup-title": "Projection test", "go-cleg-source": "hcubB(4, [2, 2, 2, 2]);" });
  await click("#game-tab-button");
  const stoneDisplay = 'document.querySelector("#display-preferences select")';
  await page.activate("#display-preferences summary");
  assert.equal(await evaluate(`${stoneDisplay}.labels[0].firstChild.textContent`), "Stone display");
  assert.deepEqual(await evaluate(`Array.from(${stoneDisplay}.options, option => option.text)`), ["Billboard", "Sphere"]);
  assert.equal(await evaluate(`${stoneDisplay}.value`), "Billboard");
  const center = 'document.querySelectorAll("#display-preferences select")[1]';
  assert.equal(await evaluate(`${center}.labels[0].firstChild.textContent`), "Center info");
  assert.deepEqual(await evaluate(`Array.from(${center}.options, option => option.text)`), ["None", "Territory"]);
  assert.equal(await evaluate(`${center}.value`), "None");
  await evaluate(`${center}.value = "Territory"; ${center}.dispatchEvent(new Event("change"))`);
  await click("#board-projection summary");
  const fourthWeight = 'document.querySelector(\'#board-projection [aria-label="Y from board dimension 4"]\')';
  assert.equal(await evaluate('document.querySelectorAll("#board-projection input").length'), 12);
  const beforeProjection = await evaluate('document.querySelector("#board [data-label=V13]").style.top');
  await evaluate(`${fourthWeight}.focus(); ${fourthWeight}.value = "1"`);
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await waitFor(`document.querySelector("#board [data-label=V13]").style.top !== ${JSON.stringify(beforeProjection)}`);
  await mouseClick("V13");
  await waitFor('document.querySelector("#board [data-label=V13]").getAttribute("aria-label").includes("Color 1 stone")');
  await evaluate(`${stoneDisplay}.value = "Sphere"; ${stoneDisplay}.dispatchEvent(new Event("change"))`);
  assert.equal(await evaluate(`${fourthWeight}.value`), "1");
  await evaluate('[...document.querySelectorAll("#local-games button")].at(-1).click()');
  assert.equal(await evaluate('document.getElementById("board-projection").hidden'), true);
  assert.equal(await evaluate(`${stoneDisplay}.value`), "Chess");
  await evaluate('[...document.querySelectorAll("#local-games button")].find(button => button.textContent.startsWith("Projection test")).click()');
  assert.equal(await evaluate(`${stoneDisplay}.value`), "Sphere");
  assert.equal(await evaluate(`${fourthWeight}.value`), "1");
  await click("#reset-projection");
  assert.equal(await evaluate(`${fourthWeight}.value`), "0");
  assert.equal(await evaluate(`${stoneDisplay}.value`), "Sphere");
  assert.equal(await evaluate(`${center}.value`), "Territory");
  await click("#history-tab-button");
}

export async function cleg(page) {
  const { evaluate, waitFor, activate, click, setupFields, submitSetup } = page;
  await openLocal(page);
  await activate("#open-help + #open-cleg-reference");
  const referenceTitle = () => evaluate('document.getElementById("cleg-reference-heading").textContent');
  const navigate = action => activate(`#cleg-reference-dialog [data-action=${action}]`);
  assert.equal(await referenceTitle(), "Cleg reference");
  await activate(".reference-links button:first-child");
  await activate(".reference-links button");
  assert.equal(await referenceTitle(), "Custom lattice examples");
  await navigate("back");
  assert.ok(await evaluate('document.querySelector(".reference-body").scrollTop > 0'));
  await navigate("forward");
  await navigate("up");
  assert.equal(await referenceTitle(), "Prescribed boards");
  await navigate("back");
  await navigate("home");
  assert.equal(await referenceTitle(), "Cleg reference");
  assert.ok(await evaluate('document.querySelector("#cleg-reference-dialog [data-action=forward]").disabled'));
  await activate("#cleg-reference-dialog .dialog-close");
  assert.equal(await evaluate("document.activeElement.id"), "open-cleg-reference");
  await click("#new-game");
  const previewFollows = selector => evaluate(`document.querySelector("${selector} + #setup-preview-holder + #setup-preview")?.checkVisibility()`);
  await setupFields({ "setup-game": "quantum-go" });
  await waitFor('!document.getElementById("setup-submit").disabled');
  assert.ok(await previewFollows("label:has(#quantum-go-cleg-source)"));
  await setupFields({ "setup-game": "chess" });
  await waitFor('!document.getElementById("setup-submit").disabled');
  assert.ok(await previewFollows("label:has(#chess-cleg-source)"));
  await setupFields({ "setup-game": "go", "go-board-preset": "rect_13_13" });
  await waitFor('document.getElementById("setup-preview").textContent.startsWith("169 vertices")');
  assert.ok(await previewFollows("label:has(#go-cleg-source)"));
  assert.equal(await evaluate('document.getElementById("go-cleg-source").value.trim()'), "rectB(13, 13);");
  const previewHeight = () => evaluate('document.getElementById("setup-preview-holder").offsetHeight');
  const height = await previewHeight();
  await setupFields({ "go-cleg-source": "1 + 2;" });
  await waitFor('document.getElementById("setup-error").textContent.includes("must produce an egr")');
  assert.equal(await previewHeight(), height, "invalid Cleg keeps the board preview slot");
  assert.equal(await evaluate('document.getElementById("setup-submit").disabled'), true);
  await activate(".cleg-constructor:has(#go-cleg-source) [aria-controls=cleg-reference-dialog]");
  await activate(".reference-links button:last-child");
  assert.equal(await referenceTitle(), "Built-in functions");
  await activate("#cleg-reference-dialog .dialog-close");
  assert.ok(await evaluate('document.getElementById("setup-dialog").open'));
  assert.equal(await evaluate('document.getElementById("go-cleg-source").value'), "1 + 2;");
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
