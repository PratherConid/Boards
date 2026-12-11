import assert from "node:assert/strict";
import { sessionParameter } from "../../dist/src/match/protocol.js";

export async function online(page) {
  const { send, on, evaluate, waitFor, click, square, viewedNode, origin } = page;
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
  const [host, guest] = await Promise.all([register("test-host"), register("test-guest")]);
  const created = await api("/matches", { config: { game: "chess" }, title: "Online Chess", listed: true, seat: 0 }, host);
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
    revision: afterMoves, requestId: "finish-match", action: { kind: "resign" },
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
