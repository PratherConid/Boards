import assert from "node:assert/strict";
import { openLocal } from "./page.mjs";

export async function ai(page) {
  const { click, evaluate, waitFor, setupFields, submitSetup, square, viewedNode, phone } = page;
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
  await click("#new-game");
  await setupFields({ "setup-game": "othello" });
  await waitFor('document.getElementById("setup-seat-0")?.value === "host"');
  await setupFields({ "setup-seat-0": "ai", "setup-seat-0-visits": 32 });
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
  const upload = async json => {
    await evaluate(`(() => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([${JSON.stringify(json)}], "experiment.json"));
      document.getElementById("ai-model-file").files = transfer.files;
    })()`);
    await click("#ai-apply");
  };
  await upload("{}");
  await waitFor('document.querySelector("#ai-error").textContent.length > 0');
  const { readFile } = await import("node:fs/promises");
  await upload(await readFile(new URL("../../src/games/othello/model.json", import.meta.url), "utf8"));
  await waitFor('document.querySelector("#ai-model-name").textContent === "experiment.json"');
  assert.ok(await evaluate('document.querySelector("#pause-ai").hidden'));
  await phone();
  await click("#panel-toggle");
  await click("#ai-tab-button");
  await click("#ai-analyze");
  await waitFor('document.querySelector("#ai-result tbody")');
  await click("#ai-result details:last-child summary");
  assert.equal(await evaluate('document.querySelector("#ai-result details[open] summary").textContent'), "Suggested line");
  assert.ok(await evaluate('document.documentElement.scrollWidth <= window.innerWidth'));
}
