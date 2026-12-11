import type { MatchSession } from "../match/session.js";

export class LocalLibrary {
  private readonly games = new Map<string, MatchSession>();
  private activeId: string | null = null;

  get active(): string | null { return this.activeId; }

  cards() {
    return Array.from(this.games, ([id, session]) => {
      const { ply, result } = session.game.view(session.head);
      const status = result ? "Finished" : `Ply ${ply}`;
      return { id, title: session.title, detail: `${session.game.info.title} · ${status}` };
    }).reverse();
  }

  open(id: string): MatchSession {
    const session = this.games.get(id);
    if (!session) throw new Error("Local game unavailable.");
    this.activeId = id;
    return session;
  }

  add(session: MatchSession): string {
    const id = `local-${this.games.size + 1}`;
    this.games.set(id, session);
    return id;
  }
}
