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

  // Pausing an AI does not turn its seat into a human seat.
  await click("#new-game");
  await page.setupFields({ "setup-game": "chess" });
  await waitFor('document.querySelector("#setup-seat-1-evaluator option[value=random]")');
  await page.setupFields({ "setup-seat-1": "ai", "setup-seat-1-evaluator": "random" });
  await page.submitSetup();
  await waitFor('!document.getElementById("setup-dialog").open');
  await page.activate("#pause-ai");
  await evaluate(toggle);
  await page.boardBounds();
  assert.ok(await evaluate(`${stopped} && ${ply} === "Ply 1"`), "stop before the paused AI's turn");
  await evaluate(toggle);
  assert.ok(await evaluate(`${stopped} && document.getElementById("command-output").textContent.includes("human")`));
  await page.activate("#pause-ai");
  await waitFor(`${ply} === "Ply 2"`);
  await evaluate(toggle);
  await waitFor(`${stopped} && ${ply} === "Ply 4"`); // The assigned AI still replies normally.
  await click("#previous-node");
  await evaluate(toggle);
  assert.ok(await evaluate(`${stopped} && ${ply} === "Ply 3"`), "review uses the viewed seat");

  // Stop a real run between frames. The history should catch up with the board.
  await startGame("go", { "go-cleg-source": "rectB(19, 19);" });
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
