import assert from "node:assert/strict";
import { testCheckpoint } from "../../dist/test/ai-fixture.js";
import { openLocal } from "./page.mjs";

export async function ai(page) {
  const { click, evaluate, waitFor, setupFields, submitSetup, square, viewedNode, phone } = page;
  const selectModel = (prefix, json) => evaluate(`(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([${JSON.stringify(json)}], "experiment.json"));
    const input = document.getElementById("${prefix}-model-file");
    input.files = transfer.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  await openLocal(page);
  const idle = 'document.getElementById("ai-stop").hidden';
  const status = 'document.getElementById("ai-status").textContent';
  await click("#ai-tab-button");
  await square("e2");
  await setupFields({ "ai-visits": 8 });
  await click("#ai-analyze");
  await waitFor(`${status}.includes("8 visits")`);
  assert.equal(await evaluate(viewedNode), "0");
  assert.equal(await evaluate('document.querySelector("#ai-result tbody tr td").textContent.includes("e")'), true);
  await click("#ai-play");
  await waitFor(`${viewedNode} === "1"`);
  assert.equal(await evaluate('document.querySelector("#ai-result").childElementCount'), 0);
  // Cancel a busy WebAssembly call by changing the viewed branch.
  await setupFields({ "ai-visits": 2000 });
  await click("#ai-play");
  assert.equal(await evaluate(idle), false);
  await click("#previous-node");
  await waitFor(`${idle} && ${viewedNode} === "0"`);
  // A cached analysis belongs to the exact selection prefix and settings.
  await setupFields({ "ai-visits": 8 });
  assert.equal(await evaluate('document.querySelector("#ai-result").childElementCount'), 0);
  await square("e2");
  await waitFor(`${status}.includes("cached")`);
  await setupFields({ "ai-temperature": 1 });
  assert.equal(await evaluate('document.querySelector("#ai-result").childElementCount'), 0);
  await setupFields({ "ai-temperature": 0 });
  await waitFor(`${status}.includes("cached")`);
  await click("#new-game");
  await setupFields({ "setup-game": "othello" });
  await waitFor('document.getElementById("setup-seat-0")?.value === "host"');
  await setupFields({ "setup-seat-0": "ai", "setup-seat-0-visits": 32 });
  assert.equal(await evaluate('document.getElementById("setup-seat-0-model").value'), "heuristic");
  await selectModel("setup", JSON.stringify(testCheckpoint()));
  assert.equal(await evaluate('document.getElementById("setup-seat-0-model").value'), "neural");
  await submitSetup();
  await waitFor(`${viewedNode} === "1" && document.getElementById("turn-status").textContent.includes("White")`);
  await click("#previous-node");
  await click("#rewind-node");
  await waitFor('document.getElementById("pause-ai").textContent === "Resume AI"');
  assert.equal(await evaluate(viewedNode), "0");
  await click("#pause-ai");
  await waitFor(`${viewedNode} === "1" || ${viewedNode} === "2"`);
  // Change an existing game to two human players and load a local
  // checkpoint without submitting a move or modifying the game config.
  await click("#ai-local summary");
  await setupFields({ "ai-seat-0": "host" });
  await click("#ai-remove-model");
  await click("#ai-apply");
  await waitFor('document.querySelector("#ai-model").value === "heuristic"');
  await click("#ai-local summary");
  await selectModel("ai", "{}");
  await click("#ai-apply");
  await waitFor('document.querySelector("#ai-error").textContent.length > 0');
  await selectModel("ai", JSON.stringify(testCheckpoint()));
  await click("#ai-apply");
  await waitFor('document.querySelector("#ai-model-name").textContent === "experiment.json"');
  assert.ok(await evaluate('document.querySelector("#pause-ai").hidden'));
  assert.equal(await evaluate('document.querySelector("#ai-model").value'), "neural");
  await setupFields({ "ai-host": "server", "ai-visits": 12, "ai-count": 2 });
  assert.equal(await evaluate('document.querySelector("#ai-model").value'), "heuristic");
  const first = await evaluate(viewedNode);
  await click("#ai-play");
  await waitFor(`${idle} && Number(${viewedNode}) === ${Number(first) + 2}`);
  const live = await evaluate(viewedNode);
  await click("#previous-node");
  await waitFor(`${status}.includes("cached")`);
  // Replaying a cached move can reach the live head. Further moves still
  // belong to the variation that started in review.
  await evaluate('document.getElementById("command-input").value="em 3"; document.getElementById("command-form").requestSubmit()');
  await waitFor(`${idle} && Number(${viewedNode}) === ${Number(live) + 2}`);
  await click("#live-node");
  assert.equal(await evaluate(viewedNode), live);
  await setupFields({ "ai-host": "browser", "ai-visits": 96 });
  await phone();
  await click("#panel-toggle");
  await click("#ai-tab-button");
  await click("#ai-analyze");
  await waitFor('document.querySelector("#ai-result tbody")');
  await click("#ai-result details:last-child summary");
  assert.equal(await evaluate('document.querySelector("#ai-result details[open] summary").textContent'), "Suggested line");
  assert.ok(await evaluate('document.documentElement.scrollWidth <= window.innerWidth'));
}
