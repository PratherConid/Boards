import assert from "node:assert/strict";
import { openLocal } from "./page.mjs";
import { onlineApi } from "./online.mjs";

export async function records(page) {
  const { activate: click, evaluate, waitFor, mouseClick: square, setupFields, submitSetup, origin } = page;
  const { api, register } = onlineApi(origin);
  const host = await register("remote-player");
  const post = async (path, body) => {
    const result = await api(path, body, host);
    const value = await result.json();
    assert.ok(result.ok, value.error);
    return value;
  };
  const current = 'new URL(location.href).searchParams.get("match")';
  await openLocal(page);
  await click("#chat-tab-button");
  await setupFields({ "chat-text": "Local notes" });
  await click("#chat-form button");
  await waitFor('document.getElementById("chat-log").textContent.includes("Local notes")');
  await click("#connect");
  await setupFields({ "account-name": "reviewer", "account-password": "browser-smoke-test" });
  await click("#account-register");
  await waitFor('document.getElementById("connect").textContent === "reviewer"');
  await click("#connect-dialog .dialog-close");
  await square("e2");
  const { id } = await post("/matches", {
    title: "Private chess", seats: ["host", { invite: "reviewer" }], listed: false, config: { game: "chess" },
  });
  const path = "/matches/" + id;
  const game = id => `#online-games [data-match="${id}"]`;
  const card = game(id);
  const account = 'document.getElementById("connect").textContent';
  await waitFor(`${account} === "reviewer (1)" && document.querySelector('${card}')?.textContent.includes("Invitation")`);
  assert.equal(await evaluate(current), null);
  assert.equal(await evaluate('document.getElementById("cancel-move").disabled'), false);
  await click("#connect #online-notice");
  await waitFor('document.getElementById("connect-dialog").open');
  assert.equal(await evaluate('document.querySelector("#connect-dialog .game-list")'), null);
  await click("#connect-dialog .dialog-close");
  await click("#control-close");
  await click(card);
  await waitFor(`${current} === "${id}" && document.getElementById("accept-request").checkVisibility({visibilityProperty:true})`);
  assert.match(await evaluate('document.getElementById("match-request").textContent'), /remote-player\s*Play as Black/);
  await evaluate('window.dispatchEvent(new Event("offline"))');
  await waitFor('document.getElementById("accept-request").disabled && document.getElementById("decline-request").disabled');
  await evaluate('window.dispatchEvent(new Event("online"))');
  await waitFor('!document.getElementById("accept-request").disabled');
  await click("#accept-request");
  await waitFor('document.getElementById("turn-status").textContent.includes("remote-player")');
  await waitFor(`document.getElementById("match-request").hidden && ${account} === "reviewer"`);
  const match = await (await api(path, undefined, host)).json();
  const { match: first } = await post(path + "/action", {
    requestId: "e4", revision: match.revision, action: { kind: "play", decision: [12, 28, 69] },
  });
  await waitFor('document.getElementById("ply-number").textContent === "Ply 1"');
  await square("e7");
  const offer = { revision: first.revision, action: { kind: "offer-draw" } };
  const { match: original } = await post(path + "/action", { requestId: "draw", ...offer });
  await waitFor(`document.querySelector('${card}')?.textContent.includes("Draw offered")`);
  await click(card);
  // The release lands on a replacement offer in exactly the same place.
  const at = await page.center("#accept-request");
  const mouse = (type, buttons) => page.send("Input.dispatchMouseEvent", { type, ...at, buttons, button: "left", clickCount: 1 });
  await mouse("mousePressed", 1);
  await post(path + "/action", {
    requestId: "cancel-draw", revision: first.revision, action: { kind: "cancel-draw", proposal: original.draw.proposal },
  });
  await waitFor('document.getElementById("match-request").hidden');
  await post(path + "/action", { requestId: "draw-again", ...offer });
  await waitFor('document.getElementById("accept-request")');
  await mouse("mouseReleased", 0);
  await click("#decline-request");
  await waitFor('document.getElementById("match-request").hidden');
  assert.equal(await evaluate('document.getElementById("cancel-move").disabled'), false);
  await square("e5");
  await waitFor('!document.getElementById("rewind-node").disabled');
  assert.ok(await evaluate('["rewind-node", "focused-rewind"].every(id => !document.getElementById(id).hidden)'));
  await click("#more-menu summary");
  await click("#rewind-node");
  await waitFor('document.querySelector("[data-action=withdraw-rewind]")');
  await click("[data-action=withdraw-rewind]");
  await waitFor('!document.getElementById("rewind-node").disabled');

  await click("#new-game");
  await setupFields({ "setup-game": "chess", "setup-mode": "online", "setup-title": "Practice" });
  await waitFor('document.getElementById("setup-seat-1")');
  await setupFields({ "setup-seat-1": "invite", "setup-invite-1": "remote-player" });
  await click("#setup-random-seats");
  await waitFor('!document.getElementById("setup-submit").disabled');
  assert.equal(await evaluate('document.getElementById("setup-invite-1").value'), "remote-player");
  await setupFields({ "setup-seat-1": "host" });
  await submitSetup();
  await waitFor('document.getElementById("game-title").textContent === "Practice"');
  const practice = await evaluate(current);
  const { revision } = await (await api(path, undefined, host)).json();
  assert.ok(revision > first.revision);
  await post(path + "/action", { requestId: "undo", revision, action: { kind: "rewind" } });
  await waitFor(`document.querySelector('${card}')?.textContent.includes("Rewind requested")`);
  assert.equal(await evaluate(current), practice);
  await click("#more-menu summary");
  await click("#resign-game");
  await waitFor('document.getElementById("resign-dialog").open');
  await setupFields({ "resign-seat": "1" });
  await click('#resign-dialog [value="resign"]');
  await waitFor('document.getElementById("resign-game").disabled');
  await waitFor(`!document.querySelector('${game(practice)}')`);
  assert.equal(await evaluate(current), practice);
  await click(card);
  await waitFor('document.getElementById("request-heading").textContent === "Rewind requested"');
  await click("#accept-request");
  await waitFor(`${current} === "${id}" && document.getElementById("ply-number").textContent === "Ply 0"`);
  await click("#next-node");
  await waitFor(`${page.viewedNode} === "1"`);
  await click("#my-archive");
  const archived = `#archive-games [data-match="${practice}"]`;
  await waitFor(`document.querySelector('${archived}')`);
  await click(archived);
  await waitFor(`${current} === "${practice}"`);
  assert.equal(await evaluate(`document.querySelector('${game(practice)}')`), null);
  const latest = await (await api(path, undefined, host)).json();
  await post(path + "/action", { requestId: "resign", revision: latest.revision, action: { kind: "resign", seat: 0 } });
  await waitFor(`document.querySelector('#archive-games [data-match="${id}"]') && !document.querySelector('${card}')`);
  assert.equal(await evaluate(account), "reviewer");
  await click(`#archive-games [data-match="${id}"]`);
  await waitFor(`${current} === "${id}" && ${page.viewedNode} === "1"`);
  await click("#chat-tab-button");
  assert.equal(await evaluate('document.getElementById("chat-log").textContent'), "");
  await click("#local-games button");
  assert.ok(await evaluate('["rewind-node", "focused-rewind"].every(id => document.getElementById(id).hidden)'));
  assert.match(await evaluate('document.getElementById("chat-log").textContent'), /Local notes/);

  const extra = await post("/matches", {
    title: "Shuffled game", seats: ["host", { invite: "reviewer" }], listed: false, randomizeSeats: true, config: { game: "chess" },
  });
  const waiting = await post("/matches", {
    title: "Temporary invite", seats: ["host", { invite: "reviewer" }], listed: false, config: { game: "chess" },
  });
  const invite = game(waiting.id);
  await waitFor(`${account} === "reviewer (2)"`);
  await click("#browse-games");
  await click(invite);
  await waitFor(`${current} === "${waiting.id}"`);
  assert.equal(await evaluate('document.getElementById("match-request").hidden'), false);
  await evaluate('window.dispatchEvent(new Event("offline"))');
  await post("/matches/" + waiting.id + "/uninvite", { seat: 1 });
  await evaluate('window.dispatchEvent(new Event("online"))');
  await waitFor(`${current} === null && !document.querySelector('${invite}')`);

  await page.phone();
  await waitFor(`${account} === "reviewer (1)"`);
  await click("#games-toggle", true);
  await waitFor('document.getElementById("workspace").classList.contains("games-overlay")');
  await click(game(extra.id), true);
  await waitFor(`${current} === "${extra.id}" && !document.getElementById("match-request").hidden`);
  assert.match(await evaluate('document.getElementById("request-offer").textContent'), /1 seat · Assigned randomly/);
  await click("#decline-request", true);
  await waitFor(`!document.querySelector('${game(extra.id)}') && ${account} === "reviewer"`);
  assert.equal(await evaluate(current), null);
  assert.equal(await evaluate('document.getElementById("workspace").classList.contains("control-overlay")'), false);
  assert.equal((await (await api("/matches/" + extra.id, undefined, host)).json()).seats[1].reserved, false);
}
