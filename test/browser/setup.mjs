import assert from "node:assert/strict";
import { openLocal } from "./page.mjs";

export async function setup(page) {
  const { click, evaluate, setupFields, submitSetup, waitFor } = page;
  await openLocal(page);
  await click("#new-game");
  // Hold already-read font bytes so the superseded build finishes entirely
  // in microtasks before the next frame, regardless of network timing.
  await evaluate(`(() => {
    const read = Response.prototype.arrayBuffer;
    Response.prototype.arrayBuffer = async function () {
      const bytes = await read.call(this);
      if (this.url.includes("/fonts/cleg/")) await new Promise(resolve => window.releaseFont = resolve);
      return bytes;
    };
  })()`);
  const release = () => evaluate("window.releaseFont(); delete window.releaseFont; new Promise(requestAnimationFrame)");
  const ready = '!document.getElementById("setup-submit").disabled';

  await setupFields({ "setup-game": "amazons", "amazons-board-preset": "str_go_40_40" });
  await waitFor("typeof window.releaseFont === 'function'");
  await setupFields({ "amazons-board-preset": "rect_10_10" });
  await waitFor(`${ready} && document.getElementById("setup-preview").textContent.startsWith("100 squares")`);
  await release();
  assert.equal(await evaluate('document.getElementById("amazons-start").value'), "ordinary");
  assert.equal(await evaluate('document.getElementById("amazons-cleg-source").value.trim()'), "rectB(10, 10);");
  assert.ok(await evaluate(ready));

  await setupFields({ "setup-game": "chess", "chess-start": "custom" });
  await waitFor(ready);
  await setupFields({ "chess-cleg-source": 'strB("GO", "Roboto-Regular", 12, 12);' });
  await waitFor("typeof window.releaseFont === 'function'");
  await setupFields({ "chess-board-preset": "rect_8_8" });
  await waitFor(ready);
  const fen = "7k/8/8/8/8/8/8/KR6 w - - 0 1";
  await setupFields({ "setup-fen": fen });
  await waitFor(ready);
  await release();
  assert.equal(await evaluate('document.getElementById("chess-position-label").textContent'), "FEN");
  assert.equal(await evaluate('document.getElementById("setup-fen").value'), fen);
  await submitSetup();
  await waitFor('!document.getElementById("setup-dialog").open && document.querySelector("#board [data-label=b1]")?.ariaLabel.includes("rook")');
}
