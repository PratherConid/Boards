import assert from "node:assert/strict";
import { testCheckpoint } from "../../dist/test/ai-fixture.js";
import { openLocal } from "./page.mjs";

export async function ai(page) {
  const { click, evaluate, waitFor, setupFields, submitSetup, square, viewedNode, phone } = page;
  const modelA = testCheckpoint(), modelB = testCheckpoint(-0.75);
  const importModels = async files => {
    await page.activate("#import-ai-resources");
    await waitFor('document.querySelector("#ai-resources-dialog").open');
    await evaluate(`(() => {
      const input = document.getElementById("browser-network-files");
      input.addEventListener("click", event => {
        event.preventDefault();
        const transfer = new DataTransfer();
        for (const [name, data] of ${JSON.stringify(files.map(({ name, bytes }) => [name, [...bytes]]))}) {
          transfer.items.add(new File([new Uint8Array(data)], name + ".onnx"));
        }
        input.files = transfer.files;
        input.dispatchEvent(new Event("change", { bubbles: true }));
      }, { once: true });
    })()`);
    await page.activate("#import-browser-networks");
    await waitFor('document.querySelector("#ai-import-status").textContent.startsWith("Imported")');
    await page.activate("#ai-resources-dialog .dialog-close");
  };
  await openLocal(page);
  const idle = 'document.getElementById("ai-stop").hidden';
  const status = 'document.getElementById("ai-status").textContent';
  await click("#ai-tab-button");
  const algorithm = id => evaluate(`(() => {
    const field = document.getElementById("${id}-algorithm");
    const options = document.getElementById(field.getAttribute("aria-controls"));
    return { name: field.labels[0].firstChild.textContent, selected: field.value,
      choices: Array.from(field.options, o => o.text), enabled: field.checkVisibility() && !field.disabled,
      evaluator: options.contains(document.getElementById("${id}-evaluator")) };
  })()`);
  const mcts = { name: "Algorithm", selected: "mcts", choices: ["MCTS", "Random"], enabled: true, evaluator: true };
  const goMcts = { ...mcts, choices: [...mcts.choices, "Random no-eye-fill"] };
  const noEyes = { ...goMcts, selected: "random-no-eye-fill", evaluator: false };
  assert.deepEqual(await algorithm("ai"), mcts);
  const choices = 'Array.from(document.querySelector("#ai-evaluator").options, o => o.value)';
  assert.deepEqual(await evaluate(choices), ["positional", "material"]);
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
  // A cached analysis belongs to the exact prefix and search settings. Temperature only affects sampling.
  await setupFields({ "ai-visits": 8 });
  assert.equal(await evaluate('document.querySelector("#ai-result").childElementCount'), 0);
  await square("e2");
  await waitFor(`${status}.includes("cached")`);
  await setupFields({ "ai-temperature": 1 });
  assert.ok(await evaluate('document.querySelector("#ai-result").childElementCount > 0'));
  assert.ok(await evaluate(`${status}.includes("cached")`));
  await setupFields({ "ai-temperature": 0 });
  await waitFor(`${status}.includes("cached")`);
  await setupFields({ "ai-algorithm": "random" });
  assert.deepEqual(await algorithm("ai"), { ...mcts, selected: "random", evaluator: false });
  assert.equal(await evaluate('document.querySelector("#ai-visits, #ai-temperature, #ai-checkpoint")'), null);
  await click("#ai-analyze");
  await waitFor(`${status}.includes("Sampled move")`);
  assert.equal(await evaluate(viewedNode), "0");
  await click("#ai-play");
  await waitFor(`Number(${viewedNode}) > 0`);
  // Switching a random seat back to MCTS starts with a valid search budget.
  await click("#new-game");
  await setupFields({ "setup-game": "go" });
  await waitFor('document.querySelector("#setup-seat-1-algorithm option[value=random-no-eye-fill]")');
  assert.equal(await evaluate('document.querySelector("#setup-seats input[type=file]")'), null);
  const defaultVisits = await evaluate('document.querySelector("#setup-seat-1-visits").value');
  await setupFields({ "setup-seat-1": "ai", "setup-seat-1-algorithm": "random-no-eye-fill" });
  assert.deepEqual(await algorithm("setup-seat-1"), noEyes);
  await submitSetup();
  await waitFor('document.querySelector("#ai-players").textContent.includes("Random no-eye-fill")');
  await click("#ai-local summary");
  assert.deepEqual(await algorithm("ai-seat-1"), noEyes);
  await setupFields({ "ai-seat-1-algorithm": "mcts" });
  assert.deepEqual(await algorithm("ai-seat-1"), goMcts);
  assert.deepEqual(await evaluate('Array.from(document.querySelector("#ai-seat-1-evaluator").options, o => o.value)'),
    ["score-atari", "neural"]);
  assert.equal(await evaluate('document.querySelector("#ai-seat-1-visits").value'), defaultVisits);
  await click("#ai-apply");
  await waitFor(`document.querySelector("#ai-players").textContent.includes("Score and atari · ${defaultVisits} visits")`);
  // Import an Othello network while playing Go, alongside an invalid file.
  await setupFields({ "ai-evaluator": "neural" });
  await importModels([{ name: "invalid", bytes: [0] }, modelA]);
  assert.match(await evaluate('document.querySelector("#ai-import-error").textContent'), /invalid.onnx/);
  assert.equal(await evaluate('document.querySelector("#ai-checkpoint").selectedOptions[0].text'), "No compatible checkpoints");
  assert.ok(await evaluate('document.querySelector("#ai-analyze").disabled'));
  // An assigned AI should answer an alternative move without changing Live.
  await click("#new-game");
  await setupFields({ "setup-game": "othello" });
  await waitFor('document.getElementById("setup-seat-1")?.value === "host"');
  await setupFields({ "setup-seat-1": "ai", "setup-seat-1-visits": 8 });
  assert.deepEqual(await algorithm("setup-seat-1"), mcts);
  await submitSetup();
  await waitFor('document.getElementById("ai-players").textContent.includes("MCTS · Position and mobility · 8 visits")');
  await waitFor('document.querySelector("#board [data-label=D3]")');
  await square("D3");
  await waitFor(`${viewedNode} === "2"`);
  await click("#first-node");
  await square("C4");
  await waitFor(`${viewedNode} === "4"`);
  await click("#previous-node");
  assert.equal(await evaluate(viewedNode), "3");
  assert.equal(await evaluate('document.getElementById("ai-play").disabled'), false);
  await click("#first-node");
  await square("C4");
  await waitFor(`${viewedNode} === "4"`);
  await click("#live-node");
  assert.equal(await evaluate(viewedNode), "2");
  await click("#new-game");
  await setupFields({ "setup-game": "othello" });
  await waitFor('document.getElementById("setup-seat-0")?.value === "host"');
  await setupFields({ "setup-seat-0": "ai", "setup-seat-0-visits": 32 });
  const evaluator = 'document.querySelector("#setup-seat-0-evaluator")';
  const checkpoint = 'document.querySelector("#setup-seat-0-checkpoint")';
  assert.equal(await evaluate('document.querySelector("#setup-seats input[type=file]")'), null);
  assert.equal(await evaluate(`${evaluator}.value`), "position-mobility");
  assert.ok(await evaluate(`${evaluator}.querySelector("option[value=neural]") !== null`));
  await setupFields({ "setup-seat-0-evaluator": "neural" });
  assert.equal(await evaluate(`${checkpoint}.value`), modelA.id);
  await submitSetup();
  await waitFor(`${viewedNode} === "1" && document.getElementById("turn-status").textContent.includes("White")`);
  await click("#previous-node");
  await click("#pause-ai");
  await waitFor('document.getElementById("pause-ai").textContent === "Resume AI"');
  assert.equal(await evaluate(viewedNode), "0");
  await click("#pause-ai");
  await click("#live-node");
  await waitFor(`${viewedNode} === "1"`);
  // Adding another network updates existing forms and preserves seat choices.
  await click("#ai-local summary");
  await importModels([modelA, { ...modelB, name: "alternate" }]);
  assert.match(await evaluate('document.querySelector("#ai-import-status").textContent'), /1 network\. 1 already loaded/);
  assert.equal(await evaluate('document.querySelector("#ai-seat-0-checkpoint").value'), modelA.id);
  assert.equal(await evaluate('document.querySelector("#ai-seat-0-checkpoint").options.length'), 3);
  await setupFields({ "ai-seat-0": "host" });
  await click("#ai-apply");
  await waitFor('!document.querySelector("#ai-local").open');
  assert.equal(await evaluate('document.querySelector("#ai-evaluator").value'), "position-mobility");
  await setupFields({ "ai-evaluator": "neural" });
  await waitFor('document.querySelector("#ai-checkpoint").options.length === 3');
  assert.ok(await evaluate('document.querySelector("#ai-analyze").disabled'));
  await setupFields({ "ai-checkpoint": modelA.id });
  assert.ok(await evaluate('document.querySelector("#pause-ai").hidden'));
  assert.equal(await evaluate('document.querySelector("#ai-evaluator").value'), "neural");
  assert.deepEqual(await evaluate(choices), ["position-mobility", "mobility", "corners", "neural"]);
  await setupFields({ "ai-visits": 1 });
  await click("#ai-analyze");
  await waitFor(`${status}.includes("1 visit")`);
  const values = 'document.querySelector("#ai-result .ai-values")?.textContent';
  const score = await evaluate(values);
  await setupFields({ "ai-checkpoint": modelB.id });
  assert.equal(await evaluate(values), undefined);
  await click("#ai-analyze");
  await waitFor(`${status}.includes("1 visit")`);
  assert.notEqual(await evaluate(values), score);
  await setupFields({ "ai-checkpoint": modelA.id });
  await waitFor(`${status}.includes("cached")`);
  assert.equal(await evaluate(values), score);
  await setupFields({ "ai-evaluator": "mobility" });
  assert.equal(await evaluate(values), undefined);
  assert.equal(await evaluate('document.getElementById("ai-checkpoint").disabled'), true);
  await setupFields({ "ai-host": "server", "ai-visits": 12, "ai-count": 2 });
  assert.equal(await evaluate('document.querySelector("#ai-evaluator").value'), "position-mobility");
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
  await click("#control-toggle");
  await click("#ai-tab-button");
  await click("#ai-analyze");
  await waitFor('document.querySelector("#ai-result tbody")');
  await click("#ai-result details:last-child summary");
  assert.equal(await evaluate('document.querySelector("#ai-result details[open] summary").textContent'), "Suggested line");
  assert.ok(await evaluate('document.documentElement.scrollWidth <= window.innerWidth'));
}
