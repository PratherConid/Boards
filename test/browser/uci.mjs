import assert from "node:assert/strict";
import { openLocal } from "./page.mjs";

export async function uci(page) {
  const { click, evaluate, waitFor, setupFields, submitSetup, viewedNode } = page;
  await openLocal(page);
  await click("#ai-tab-button");
  await click("#ai-analysis > summary");
  assert.equal(await evaluate('document.querySelector("#ai-algorithm option[value=uci]") === null'), true);
  await setupFields({ "ai-host": "server", "ai-algorithm": "uci" });
  await waitFor('document.getElementById("ai-engine")?.value === "example"');
  assert.ok(await evaluate('document.getElementById("ai-model").disabled && !document.getElementById("ai-evaluator")'));
  await setupFields({ "ai-limit": "depth", "ai-budget": 8, "ai-multi-pv": 2, "ai-live": true });
  await page.square("e2");
  const blocked = await evaluate('document.getElementById("ai-status").textContent');
  assert.match(blocked, /Finish or cancel/);
  assert.ok(await evaluate('["ai-analyze", "ai-play", "ai-live"].every(id => document.getElementById(id).disabled)'));
  // Both commands must give the panel's reason immediately, before any remote search.
  for (const command of ["analyze", "ai", "em 2"]) assert.equal(await page.command(command), blocked);
  await click("#cancel-move");
  assert.match(await page.command("ai 10"), /visits/);
  await click("#ai-analyze");
  await waitFor('document.getElementById("ai-status").textContent.includes("Selected move")');
  assert.equal(await evaluate('document.querySelectorAll("#ai-result table tbody tr").length'), 2);
  assert.match(await evaluate('document.getElementById("ai-result").textContent'), /0\.34 pawns.*Mated in 3/);
  assert.equal(await evaluate(viewedNode), "0");
  await setupFields({ "ai-limit": "nodes", "ai-budget": 512, "ai-skill-level": 0 });
  await click("#ai-play");
  await waitFor(viewedNode + ' === "1"');

  await click("#new-game");
  await setupFields({ "setup-game": "chess" });
  await setupFields({ "setup-seat-0": "ai", "setup-seat-0-host": "server", "setup-seat-0-algorithm": "uci" });
  const picker = 'document.getElementById("setup-seat-0-engine")';
  await waitFor(picker + '?.value === "example"');
  await setupFields({ "chess-check-attack-on-king": false });
  await waitFor(picker + '.validationMessage.includes("Check Attack")');
  await setupFields({ "chess-check-attack-on-king": true, "setup-seat-0-skill-level": 7 });
  await waitFor(picker + ".checkValidity()");
  await submitSetup();
  await waitFor(viewedNode + ' === "1"');
  await click("#ai-tab-button");
  await click("#ai-local summary");
  assert.equal(await evaluate('document.getElementById("ai-seat-0-skill-level").value'), "7");
}
