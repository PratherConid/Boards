import assert from "node:assert/strict";
import { maxMatchTitleLength, sessionParameter } from "../../dist/src/match/protocol.js";
import { openLocal } from "./page.mjs";

export async function rooms(page) {
  const { click, evaluate, waitFor, startGame, setupFields, send, on } = page;
  await openLocal(page);
  const matchId = 'new URL(location.href).searchParams.get("match")';
  const field = 'document.getElementById("chat-text").value';
  const openRoom = async id => {
    const selector = `#online-games [data-match="${id}"]`;
    await waitFor(`document.querySelector('${selector}')`);
    await click(selector);
    await waitFor(`${matchId} === "${id}"`);
  };
  const register = async (name, switching = false) => {
    await click("#connect");
    if (switching) await click("#account-switch");
    await setupFields({ "account-name": name, "account-password": "browser-smoke-test" });
    await click("#account-register");
    await waitFor(`document.getElementById("connect").textContent === "${name}"`);
  };
  await register("draft-author");
  await click("#connect-dialog .dialog-close");
  // Closing a submitted form releases the next setup, even while its reply is in flight.
  let held, method = "POST";
  on("Fetch.requestPaused", async ({ requestId, request }) => {
    if (request.method !== method) return send("Fetch.continueRequest", { requestId });
    held = requestId;
    await evaluate("window.replyPaused = true");
  });
  await send("Fetch.enable", { patterns: [{ urlPattern: "*/api/matches?*", requestStage: "Response" }] });
  await page.activate("#new-game");
  await setupFields({ "setup-game": "chess", "setup-mode": "online", "setup-title": "Delayed" });
  await waitFor('!document.getElementById("setup-submit").disabled');
  await setupFields({ "setup-seat-1": "ai" });
  assert.deepEqual(await evaluate(`["host", "algorithm"].map(name => {
    const field = document.getElementById("setup-seat-1-" + name);
    return [field.value, field.disabled];
  })`), [["server", true], ["mcts", false]]);
  await page.activate("#setup-submit");
  await waitFor("window.replyPaused");
  await page.activate("#setup-dialog .dialog-close");
  await page.activate("#new-game");
  await waitFor('!document.getElementById("setup-submit").disabled');
  await send("Fetch.disable");
  await page.boardBounds();
  assert.ok(await evaluate(`document.getElementById("setup-dialog").open && ${matchId} === null`));
  await page.activate("#setup-dialog .dialog-close");
  await evaluate("window.replyPaused = false");
  await startGame("go", {
    "setup-mode": "online", "go-preset": "forced",
    "go-board-preset": "rect_19_19_nis_(rrmp_0.1_(all))_nis_(conve_quad_(conva_node_(all)))",
  });
  const title = await evaluate('document.getElementById("game-title").textContent');
  assert.match(title, /^Forced-pass-only Go · rect 19 19 .*…$/);
  assert.ok(title.length <= maxMatchTitleLength);
  const first = await evaluate(matchId);
  await setupFields({ "command-input": "s" });
  await evaluate('document.getElementById("command-form").requestSubmit()');
  await waitFor('document.getElementById("command-output").textContent.includes("only available in local games")');
  await click("#chat-tab-button");
  await setupFields({ "chat-text": "same draft" });
  await startGame("chess", { "setup-mode": "online", "setup-title": "Second room" });
  const second = await evaluate(matchId);
  assert.equal(await evaluate(field), "");
  // The older room request cannot close a dialog the player opened afterwards.
  method = "GET";
  await send("Fetch.enable", { patterns: [{ urlPattern: `*/matches/${first}?*`, requestStage: "Response" }] });
  await page.activate(`#online-games [data-match="${first}"]`);
  await waitFor("window.replyPaused");
  await page.activate("#connect");
  await send("Fetch.continueRequest", { requestId: held });
  await send("Fetch.disable");
  await page.boardBounds();
  assert.ok(await evaluate(`document.getElementById("connect-dialog").open && ${matchId} === "${second}"`));
  await page.activate("#connect-dialog .dialog-close");
  await evaluate("window.replyPaused = false");
  await openRoom(first);
  assert.equal(await evaluate(field), "same draft");

  // Hold the first room's response while the second room sends its own message.
  method = "POST";
  await send("Fetch.enable", { patterns: [{ urlPattern: `*/matches/${first}/chat?*`, requestStage: "Response" }] });
  await click("#chat-form button");
  await waitFor("window.replyPaused");
  await openRoom(second);
  await setupFields({ "chat-text": "second room message" });
  await click("#chat-form button");
  await waitFor(`${field} === "" && document.getElementById("chat-log").textContent.includes("second room message")`);
  await setupFields({ "chat-text": "same draft" });
  await send("Fetch.continueRequest", { requestId: held });
  await send("Fetch.disable");
  await openRoom(first);
  await waitFor(`${field} === ""`);
  await openRoom(second);
  assert.equal(await evaluate(field), "same draft");
  await register("other-author", true);
  await waitFor(`${matchId} === "${second}" && !document.getElementById("connect-dialog").open`);
  assert.equal(await evaluate(field), "");
}

export function onlineApi(origin) {
  const api = (path, body, credentials) => {
    const address = new URL(`/api${path}`, origin);
    if (credentials) address.searchParams.set(sessionParameter, credentials.sessionId);
    const headers = credentials ? { cookie: credentials.cookie } : {};
    return fetch(address, body === undefined ? { headers } : {
      method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
  };
  const password = "browser-smoke-test";
  const register = async name => {
    const result = await api("/register", { name, password });
    assert.equal(result.status, 201);
    const { sessionId } = await result.json();
    return { sessionId, cookie: result.headers.get("set-cookie").split(";")[0] };
  };
  return { api, register, password };
}

export async function online(page) {
  const { send, on, evaluate, waitFor, click, square, viewedNode, origin } = page;
  const { api, register, password } = onlineApi(origin);
  const [host, guest] = await Promise.all([register("test-host"), register("test-guest")]);
  const created = await api("/matches", { config: { game: "chess" }, title: "Online Chess", listed: true, seats: ["host", "open"] }, host);
  assert.equal(created.status, 201);
  const { id } = await created.json();
  const joined = await api(`/matches/${id}/join`, { seat: 1 }, guest);
  assert.equal(joined.status, 200);
  const { revision } = await joined.json();
  let streamRequests = 0;
  on("Fetch.requestPaused", async ({ requestId }) => {
    if (++streamRequests === 1) await send("Fetch.fulfillRequest", { requestId, responseCode: 503 });
    else await send("Fetch.continueRequest", { requestId });
  });
  await send("Fetch.enable", { patterns: [{ urlPattern: "*/events?*", resourceType: "EventSource" }] });
  await send("Page.navigate", { url: `${origin}/?match=${id}` });
  await waitFor('document.getElementById("turn-status")?.textContent === "Reconnecting…" && navigator.onLine');
  const played = await api(`/matches/${id}/action`, {
    revision, requestId: "during-outage", action: { kind: "play", decision: [12, 28, 69] },
  }, host);
  assert.equal(played.status, 200);
  await waitFor('document.getElementById("ply-number").textContent === "Ply 1"');
  assert.ok(streamRequests >= 2);

  const signedIn = name => `document.getElementById("connect")?.textContent === ${JSON.stringify(name)}`;
  const online = 'document.getElementById("game-mode")?.textContent.endsWith("Live") && document.getElementById("game-title")?.textContent === "Online Chess"';
  const ply = number => `document.getElementById("ply-number")?.textContent === "Ply ${number}"`;
  const logIn = async (name, sessionId, switchAccount = false) => {
    await click("#connect", sessionId);
    if (switchAccount) await click("#account-switch", sessionId);
    await evaluate(`(() => {
      document.getElementById("account-name").value = ${JSON.stringify(name)};
      document.getElementById("account-password").value = ${JSON.stringify(password)};
      document.getElementById("account-login").click();
    })()`, sessionId);
    await waitFor(`(${signedIn(name)}) && (${online})`, sessionId);
  };
  await logIn("test-host");
  await send("Page.reload");
  await waitFor(`${signedIn("test-host")} && ${online}`);

  const { targetId } = await send("Target.createTarget", { url: "about:blank", newWindow: true });
  const { sessionId: guestWindow } = await send("Target.attachToTarget", { targetId, flatten: true });
  await send("Runtime.enable", {}, guestWindow);
  await send("Page.navigate", { url: `${origin}/?match=${id}` }, guestWindow);
  await waitFor(online, guestWindow);
  assert.ok(await evaluate(signedIn("Connect"), guestWindow));
  // Reproduce the initial selection copied when a window opens from a signed-in tab.
  const storageKey = "boards.online-session";
  const copiedSelection = await evaluate(`sessionStorage.getItem(${JSON.stringify(storageKey)})`);
  await evaluate(`sessionStorage.setItem(${JSON.stringify(storageKey)}, ${JSON.stringify(copiedSelection)})`, guestWindow);
  await send("Page.reload", {}, guestWindow);
  await waitFor(`${signedIn("test-host")} && ${online}`, guestWindow);
  await logIn("test-guest", guestWindow, true);
  await square("e7", guestWindow);
  await square("e5", guestWindow);
  await waitFor(`${signedIn("test-host")} && ${ply(2)}`);
  await square("g1");
  await square("f3");
  await waitFor(`${signedIn("test-guest")} && ${ply(3)}`, guestWindow);
  await click("#connect", guestWindow);
  await click("#account-logout", guestWindow);
  await waitFor(signedIn("Connect"), guestWindow);
  await send("Page.reload");
  await waitFor(`${signedIn("test-host")} && ${online} && ${ply(3)}`);

  await click("#first-node");
  const reviewSquare = 'document.querySelector("#board [data-label=d2]").getAttribute("aria-disabled")';
  assert.equal(await evaluate(reviewSquare), "true");
  const { revision: afterMoves } = await (await api(`/matches/${id}`, undefined, guest)).json();
  const finished = await api(`/matches/${id}/action`, {
    revision: afterMoves, requestId: "finish-match", action: { kind: "resign", seat: 1 },
  }, guest);
  assert.equal(finished.status, 200);
  await waitFor(`${reviewSquare} === "false"`);
  await square("d2");
  await square("d4");
  await waitFor(`${viewedNode} === "5"`);
  await click("#live-node");
  assert.equal(await evaluate(viewedNode), "4");
  await send("Target.closeTarget", { targetId });
}
