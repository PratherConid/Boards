import type { MatchSession } from "../match/session.js";
import { LocalMatch, type LocalEngines } from "./match-access.js";

export class LocalLibrary {
  private readonly games = new Map<string, LocalMatch>();
  private nextId = 1n;
  private activeId: string | null = null;

  get active(): string | null { return this.activeId; }

  cards() {
    return Array.from(this.games, ([id, { session }]) => {
      const { ply, result } = session.game.summary(session.head);
      const status = result ? "Finished" : `Ply ${ply}`;
      return { id, title: session.title, detail: `${session.game.info.title} · ${status}` };
    }).reverse();
  }

  open(id: string): LocalMatch {
    const match = this.games.get(id);
    if (!match) throw new Error("Local game unavailable.");
    this.activeId = id;
    return match;
  }

  add(session: MatchSession, engines?: LocalEngines): string {
    const id = `local-${this.nextId++}`;
    this.games.set(id, new LocalMatch(id, session, engines));
    return id;
  }
}
