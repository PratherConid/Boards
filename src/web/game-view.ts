import type { OpenGame } from "../games/catalog.js";
import { BoardViewport } from "./board/camera.js";
import type { MatchAccess } from "./match-access.js";

export type Destination = number | "first" | "back" | "next" | "last" | "live" | { plies: number };

interface Place {
  online: boolean;
  viewport: BoardViewport;
  viewed: number;
  anchor: number;
  head: number;
  revision: number;
  rewind?: number;
}

/** Keep only lightweight, tab-local state between opens. The active view owns the path cache. */
export class GameViews {
  private readonly places = new Map<string, Place>();

  open(match: MatchAccess): GameView {
    const { head } = match.session;
    const place = this.places.get(match.id) ?? {
      online: match.online, viewport: new BoardViewport(), viewed: head, anchor: head, head, revision: -1,
    };
    this.places.set(match.id, place);
    return new GameView(match, place);
  }

  clearOnline(): void {
    for (const [id, place] of this.places) if (place.online) this.places.delete(id);
  }
}

export class GameView {
  private cached?: { game: OpenGame; anchor: number; size: number; path: readonly number[] };

  constructor(readonly match: MatchAccess, private readonly place: Place) {
    this.sync();
  }

  get viewed() { return this.place.viewed; }
  get viewport() { return this.place.viewport; }

  get path(): readonly number[] {
    const { game } = this.match.session;
    const { anchor } = this.place;
    if (this.cached?.game !== game || this.cached.anchor !== anchor || this.cached.size !== game.size) {
      this.cached = { game, anchor, size: game.size, path: branchPath(game, anchor) };
    }
    return this.cached.path;
  }

  choose(node: number): void {
    this.place.viewed = this.place.anchor = node;
  }

  /** Selecting a position chooses a line. Stepping along it keeps the chosen continuation. */
  navigate(to: Destination): void {
    const { game, head } = this.match.session;
    if (typeof to === "number") {
      game.describe(to); // validate before changing the selection
      this.choose(to);
    } else if (to === "live") this.choose(head);
    else if (to === "first") this.place.viewed = 0;
    else if (to === "last") this.place.viewed = this.path.at(-1)!;
    else if (to === "back") this.place.viewed = game.describe(this.viewed).parent ?? this.viewed;
    else if (to === "next") this.place.viewed = this.path[this.path.indexOf(this.viewed) + 1] ?? this.viewed;
    else this.place.viewed = jumpByPlies(game, this.path, this.viewed, to.plies);
  }

  /** Follow an advancing head from live play. Keep a reviewed branch in an append-only tree.
   * Return whether the new position or a rewind vote invalidates the current move draft. */
  sync(): boolean {
    const { head, revision, game } = this.match.session;
    const pending = this.match.online ? this.match.pendingRewindTarget : undefined;
    const place = this.place;
    if (revision === place.revision && pending === place.rewind) return false;
    const invalid = revision < place.revision || place.viewed >= game.size || place.anchor >= game.size;
    const following = place.viewed === place.head || (place.viewed === place.rewind && pending === undefined);
    const moved = invalid || (head !== place.head && following);
    if (moved) this.choose(head);
    const voting = place.rewind !== pending;
    place.head = head;
    place.revision = revision;
    place.rewind = pending;
    return moved || voting;
  }
}

function branchPath(game: OpenGame, node: number): number[] {
  const chosen = game.describe(node);
  const path = [node];
  for (let parent = chosen.parent; parent !== null; parent = game.describe(parent).parent) path.push(parent);
  path.reverse();
  for (let child = chosen.children[0]; child !== undefined; child = game.describe(child).children[0]) path.push(child);
  return path;
}

/** Stay on the selected line. A move and its resolved chance event can share a ply. */
function jumpByPlies(game: OpenGame, path: readonly number[], viewed: number, delta: number): number {
  const target = game.summary(viewed).ply + delta;
  if (target <= 0) return path[0];
  let index = path.indexOf(viewed);
  while (index > 0 && game.summary(path[index]).ply > target) index--;
  while (index + 1 < path.length && game.summary(path[index + 1]).ply <= target) index++;
  return path[index];
}
