import assert from "node:assert/strict";
import { openLocal } from "./page.mjs";

export async function selfPlay(page) {
  const { click, evaluate, waitFor, startGame, historyState, historyNode, viewedNode } = page;
  await openLocal(page);
  const toggle = `document.getElementById("command-input").value = "s";
    document.getElementById("command-form").requestSubmit();`;
  const stopped = 'document.getElementById("stop-self-play").hidden';
  const ply = 'document.getElementById("ply-number").textContent';
  const indicator = 'document.getElementById("history-page").textContent';
  // Cancel before the first frame, then verify no scheduled callback survives.
  assert.deepEqual(await evaluate(`(() => {
    ${toggle}
    const started = !${stopped};
    ${toggle}
    return [started, ${stopped}];
  })()`), [true, true]);
  await page.boardBounds();
  assert.equal(await evaluate(ply), "Ply 0");

  // A paused AI holds the run at its turn. Resuming it should finish the game
  // without a second command, including two more random human turns.
  await click("#new-game");
  await page.setupFields({ "setup-game": "go", "go-cleg-source": "rectB(5, 5);", "go-plies": "6" });
  await waitFor('document.querySelector("#setup-seat-1-evaluator option[value=random-no-eye-fill]")');
  await page.setupFields({ "setup-seat-1": "ai", "setup-seat-1-evaluator": "random-no-eye-fill" });
  await page.submitSetup();
  await waitFor('!document.getElementById("setup-dialog").open');
  await page.activate("#pause-ai");
  await evaluate(toggle);
  await page.boardBounds();
  assert.ok(await evaluate(`!${stopped} && ${ply} === "Ply 1"`), "wait for the paused AI");
  await page.activate("#pause-ai");
  await waitFor(`${stopped} && ${ply} === "Ply 6"`);
  await click("#previous-node");
  await evaluate(toggle);
  assert.ok(await evaluate(`${stopped} && ${ply} === "Ply 5" && document.getElementById("command-output").textContent.includes("human")`));
  await click("#first-node");
  await evaluate(toggle);
  await waitFor(`${stopped} && ${ply} === "Ply 6"`);
  await click("#live-node");
  assert.equal(await evaluate(viewedNode), "6");

  // Stop after the first random batch hands off to the worker, before it can reply.
  await click("#first-node");
  await evaluate(`new Promise(resolve => {
    ${toggle}
    requestAnimationFrame(() => {
      document.getElementById("stop-self-play").click();
      resolve();
    });
  })`);
  await page.boardBounds();
  assert.ok(await evaluate(`${stopped} && ${ply} === "Ply 1" && document.getElementById("pause-ai").textContent === "Resume AI"`));

  // Stop a real run between frames. The history should catch up with the board.
  await startGame("go", { "go-cleg-source": "rectB(19, 19);", "go-plies": "" });
  const [running, before, after, paused] = await evaluate(`new Promise(resolve => {
    ${toggle}
    requestAnimationFrame(() => {
      const running = !${stopped};
      const before = ${ply};
      document.getElementById("stop-self-play").click();
      requestAnimationFrame(() => resolve([running, before, ${ply}, ${stopped}]));
    });
  })`);
  assert.ok(running && paused);
  assert.notEqual(before, "Ply 0");
  assert.equal(before, after);
  assert.equal("Ply " + (await historyState()).viewed, after);

  // An unattainable winning length guarantees exactly 81 moves.
  await startGame("gomoku", { "gomoku-size": "9", "gomoku-win-length": "10" });
  await evaluate(toggle);
  await waitFor(`${stopped} && ${ply} === "Ply 81"`);
  assert.equal(await evaluate(indicator), "1 / 4");
  assert.deepEqual((await historyState()).path, Array.from({ length: 25 }, (_, i) => 81 - i));
  await click("#history-older");
  assert.equal(await evaluate(ply), "Ply 81");
  assert.deepEqual((await historyState()).path, Array.from({ length: 25 }, (_, i) => 56 - i));
  await click("#history-oldest");
  assert.deepEqual((await historyState()).path, [6, 5, 4, 3, 2, 1, 0]);
  await historyNode(6);
  await page.activate("#chat-tab-button");
  await click("#next-node");
  assert.equal(await evaluate(viewedNode), "7");
  assert.equal(await evaluate(indicator), "3 / 4");
  await page.activate("#history-tab-button");
  await page.boardBounds();
  assert.ok(await evaluate(`["#move-tree [aria-current=step]", "#control-close", "#chat-tab-button"].every(selector => {
    const item = document.querySelector(selector);
    const r = item.getBoundingClientRect();
    return item.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  })`), "Return to the reviewed row without losing panel navigation");
  await click("#history-newer");
  assert.equal(await evaluate(indicator), "2 / 4");
  await click("#history-newest");
  assert.equal(await evaluate(ply), "Ply 7");
  await click("#live-node");
  assert.equal(await evaluate(viewedNode), "81");

  // Swap the last two moves of the finished game and let self-play finish the variation.
  await historyNode(80);
  const last = await evaluate('document.querySelector("#board [aria-label$=empty]").dataset.label');
  await historyNode(79);
  await page.square(last);
  await waitFor(`${viewedNode} === "82"`);
  await evaluate(toggle);
  await waitFor(`${stopped} && ${viewedNode} === "83"`);
  assert.equal(await evaluate(ply), "Ply 81");
  assert.deepEqual((await historyState()).path.slice(0, 3), [83, 82, 79]);
  await click("#live-node");
  assert.equal(await evaluate(viewedNode), "81");
}
