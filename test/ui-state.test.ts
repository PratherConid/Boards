import assert from "node:assert/strict";
import test from "node:test";
import type { MatchListing } from "../src/match/protocol.js";
import { DirectoryState } from "../src/web/directory-state.js";
import { Workspace } from "../src/web/workspace.js";

test("the active task survives presentation changes and only its owner may dismiss it", () => {
  const workspace = new Workspace("compact");
  workspace.toggle("games");
  workspace.openBoard("invite");
  assert.equal(workspace.view.front, "control");
  assert.equal(workspace.view.tab, "game");
  workspace.select("chat");
  workspace.resolve("invite");
  assert.equal(workspace.view.front, "control");
  workspace.resize("wide");
  assert.equal(workspace.view.front, null);
  workspace.resize("compact", "control");
  assert.equal(workspace.view.front, "control");
  workspace.expand();
  workspace.focus(true);
  assert.equal(workspace.view.front, null);
  workspace.resize("split");
  workspace.focus(false);
  workspace.expand();
  assert.equal(workspace.view.tab, "chat");
  assert.equal(workspace.view.control.interactive, true);
  workspace.toggle("games");
  assert.equal(workspace.view.control.interactive, false);
  workspace.toggle("control");
  assert.equal(workspace.view.front, null);
  assert.equal(workspace.view.control.interactive, true);
  workspace.resize("compact");
  workspace.openBoard("vote");
  workspace.resolve("vote");
  assert.equal(workspace.view.front, null);
});

const game: MatchListing = {
  id: "one", game: "chess", title: "One", sequence: 1, mode: "playing", seats: 2, occupied: 2,
  ply: 0, yourTurn: true, tracked: true, following: false, request: null,
};

test("account activity wins over delayed directory reads, even for an invitation never shown", () => {
  const state = new DirectoryState();
  const invitation: MatchListing = { ...game, mode: "waiting", request: "invitation", occupied: 1 };
  const pending = state.beginRead("games");
  state.receive({ active: [] });
  pending.apply([invitation, { ...game, id: "public", tracked: false }]);
  assert.deepEqual(state.games.map(({ card }) => card.id), ["public"]);
  state.receive({ id: game.id, match: invitation });
  assert.equal(state.games[0].card.request, "invitation");
  const stale = state.beginRead("games");
  state.receive({ id: game.id, match: null });
  stale.apply([invitation]);
  assert.equal(state.games.length, 0);
});

test("a board update and a stream event can end a game in either order during paging", () => {
  for (const boardFirst of [true, false]) {
    const state = new DirectoryState();
    state.receive({ active: [game] });
    state.browse("archive");
    const games = state.beginRead("games");
    const archive = state.beginRead("archive");
    const final: MatchListing = { ...game, sequence: 2, mode: "finished", ply: 50, yourTurn: false };
    if (boardFirst) state.select(final);
    state.receive({ id: game.id, match: final });
    if (!boardFirst) state.select(final);
    games.apply([game]);
    archive.apply([{ ...final, id: "two" }, final]);
    assert.equal(state.current, game.id);
    assert.equal(state.games.length, 0);
    assert.deepEqual(state.archive.map(({ card }) => [card.id, card.ply]), [["one", 50], ["two", 50]]);
    const more = state.beginRead("archive");
    state.browse("games");
    assert.equal(more.apply([final]), false);
    assert.equal(state.archive.length, 0);
  }
});
