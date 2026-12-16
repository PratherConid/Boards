import assert from "node:assert/strict";
import { openLocal } from "./page.mjs";

export async function workspace(page) {
  const { activate, boardBounds, boardCenter, evaluate, mouseClick, send, waitFor, viewedNode } = page;
  await openLocal(page);
  const lock = 'document.getElementById("lock-view").getAttribute("aria-pressed") === "true"';
  const input = 'document.getElementById("chat-text")';
  const boardActive = '!document.getElementById("main-area").inert';
  const chat = 'document.getElementById("chat-tab-button").getAttribute("aria-selected") === "true"';
  await mouseClick("e2");
  await mouseClick("e4");
  await waitFor(`${viewedNode} === "1"`);
  // A held pointer cannot start a selection on the position navigated to in between.
  const point = await boardCenter("d2");
  await send("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", buttons: 1, clickCount: 1 });
  await page.setupFields({ "command-input": "back" });
  await evaluate('document.getElementById("command-form").requestSubmit()');
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", clickCount: 1 });
  assert.ok(await evaluate('document.getElementById("cancel-move").disabled'));
  await mouseClick("d2");
  await mouseClick("d4");
  await waitFor(`${viewedNode} === "2"`);
  await activate("#previous-node");
  await activate("#view-menu summary");
  await activate("#zoom-out");
  await activate("#view-menu summary");
  await activate("#lock-view");
  await activate("#chat-tab-button");
  await page.setupFields({ "chat-text": "First move" });
  await activate("#chat-form button");
  await waitFor('document.getElementById("chat-log").textContent.includes("First move")');
  await page.setupFields({ "chat-text": "Unsent note" });
  await boardBounds();
  const camera = await boardCenter("c3");

  await page.startGame("chess", { "setup-title": "Another game" });
  assert.equal(await evaluate(lock), false);
  assert.equal(await evaluate(input + ".value"), "");
  await activate("#local-games button:last-child");
  await boardBounds();
  assert.ok(await evaluate(lock));
  assert.deepEqual(await boardCenter("c3"), camera);
  assert.equal(await evaluate(input + ".value"), "Unsent note");
  await activate("#next-node");
  assert.equal(await evaluate(viewedNode), "2");

  await page.phone();
  const before = await boardBounds();
  await activate("#games-toggle", true);
  assert.deepEqual(await boardBounds(), before);
  assert.equal(await evaluate(boardActive), false);
  await activate("#panel-toggle", true);
  await activate("#panel-expand", true);
  await page.viewport(1366, 768, true);
  await boardBounds();
  await activate("#panel-expand", true);
  assert.ok(await evaluate(`${chat} && ${boardActive} && !document.getElementById("game-panel").inert`));
  await activate("#chat-text", true);
  await page.viewport(844, 390, true);
  await boardBounds();
  assert.ok(await evaluate(`document.activeElement === ${input} && ${input}.value === "Unsent note"`));
  await page.viewport(568, 320, true);
  await boardBounds();
  await activate("#chat-log p", true);
  await activate("#panel-close", true);
  assert.ok(await evaluate(boardActive));
}
