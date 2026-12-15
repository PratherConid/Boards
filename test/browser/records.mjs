import assert from "node:assert/strict";
import { openLocal } from "./page.mjs";
import { onlineApi } from "./online.mjs";

export async function records(page) {
  const { click, evaluate, waitFor, square, setupFields, submitSetup, origin } = page;
  const { api, register } = onlineApi(origin);
  const host = await register("remote-player");
  const post = async (path, body) => {
    const result = await api(path, body, host);
    const value = await result.json();
    assert.ok(result.ok, value.error);
    return value;
  };
  const action = async name => {
    const item = `[...document.querySelectorAll("#match-actions button")].find(b => b.textContent.startsWith(${JSON.stringify(name)}))`;
    await waitFor(item);
    await evaluate(item + ".click()");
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
  const card = `#online-games [data-match="${id}"]`;
  await waitFor(`document.querySelector('${card}')?.textContent.includes("Invitation")`);
  assert.equal(await evaluate(current), null);
  assert.equal(await evaluate('document.getElementById("cancel-move").disabled'), false);
  await click(card);
  await click("#game-tab-button");
  await action("Accept invitation");
  await waitFor('document.getElementById("turn-status").textContent.includes("remote-player")');
  const match = await (await api(path, undefined, host)).json();
  const { match: first } = await post(path + "/action", {
    requestId: "e4", revision: match.revision, action: { kind: "play", decision: [12, 28, 69] },
  });
  await waitFor('document.getElementById("ply-number").textContent === "Ply 1"');
  await square("e7");
  await square("e5");
  await waitFor('!document.getElementById("rewind-node").disabled');
  await click("#rewind-node");
  await action("Withdraw rewind request");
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
  await click("#resign-game");
  await waitFor('document.getElementById("resign-dialog").open');
  await setupFields({ "resign-seat": "1" });
  await click('#resign-dialog [value="resign"]');
  await waitFor('document.getElementById("resign-game").disabled');
  await click(card);
  await action("Accept rewind");
  await waitFor(`${current} === "${id}" && document.getElementById("ply-number").textContent === "Ply 0"`);
  await click("#connect");
  await click("#my-archive");
  const archived = `#archive-games [data-match="${practice}"]`;
  await waitFor(`document.querySelector('${archived}')`);
  await click(archived);
  await waitFor(`${current} === "${practice}"`);
  await click("#chat-tab-button");
  assert.equal(await evaluate('document.getElementById("chat-log").textContent'), "");
  await click("#local-games button");
  assert.match(await evaluate('document.getElementById("chat-log").textContent'), /Local notes/);

  const waiting = await post("/matches", {
    title: "Temporary invite", seats: ["host", { invite: "reviewer" }], listed: false, config: { game: "chess" },
  });
  const invite = `#online-games [data-match="${waiting.id}"]`;
  await waitFor(`document.querySelector('${invite}')`);
  await click(invite);
  await waitFor(`${current} === "${waiting.id}"`);
  await evaluate('window.dispatchEvent(new Event("offline"))');
  await post("/matches/" + waiting.id + "/uninvite", { seat: 1 });
  await evaluate('window.dispatchEvent(new Event("online"))');
  await waitFor(`${current} === null && !document.querySelector('${invite}')`);
}
