import type { DatabaseSync } from "node:sqlite";
import type { RecordEvent, RecordedNode } from "../core/game-tree.js";
import type { GameConfig } from "../games/catalog.js";
import { MatchSession, type MatchHeader } from "../match/session.js";
import { HttpError } from "./errors.js";
import { Room } from "./room.js";
import { RoomRecords } from "./room-records.js";

interface MatchRow { id: string; data: string }
interface NodeRow { node_id: number; parent: number; event: string }

export type StoredRoom = ReturnType<Room["serialize"]> & {
  readonly snapshot: Omit<MatchHeader, "config">;
  readonly nodeCount: number;
  readonly actor: number | null;
  readonly ply: number;
};

export class MatchStore {
  private readonly cache = new Map<string, { source: string; session: MatchSession; nodeCount: number }>();

  constructor(private readonly db: DatabaseSync, private readonly now: () => number) {}

  private remember(id: string, source: string, session: MatchSession, nodeCount: number): void {
    this.cache.delete(id);
    this.cache.set(id, { source, session, nodeCount });
    if (this.cache.size > 64) this.cache.delete(this.cache.keys().next().value!);
  }

  invalidate(id: string): void { this.cache.delete(id); }

  private readNodes(id: string, expected: number): readonly RecordedNode[] {
    const rows = this.db.prepare("SELECT node_id, parent, event FROM match_nodes WHERE match_id = ? AND node_id <= ? ORDER BY node_id")
      .all(id, expected) as unknown as NodeRow[];
    if (rows.length !== expected || rows.some((row, index) => row.node_id !== index + 1)) {
      throw new Error(`Incomplete game history for match ${id}.`);
    }
    return rows.map(({ parent, event }) => ({ parent, event: JSON.parse(event) as RecordEvent }));
  }

  private readConfig(id: string): GameConfig {
    const row = this.db.prepare("SELECT config FROM match_definitions WHERE match_id = ?").get(id) as { config: string } | undefined;
    if (!row) throw new Error(`Missing game definition for match ${id}.`);
    return JSON.parse(row.config) as GameConfig;
  }

  load(id: string): Room {
    const row = this.db.prepare("SELECT id, data FROM matches WHERE id = ?").get(id) as MatchRow | undefined;
    if (!row) throw new HttpError(404, "Match not found.");
    const data = JSON.parse(row.data) as StoredRoom;
    const { snapshot, nodeCount } = data;
    if (!Number.isSafeInteger(nodeCount) || nodeCount < 0) throw new HttpError(409, "Unsupported stored match format.");
    const cached = this.cache.get(id);
    const session = cached?.source === row.data ? cached.session
      : new MatchSession(this.readConfig(id), snapshot.title, { ...snapshot, tree: { nodes: this.readNodes(id, nodeCount) } });
    this.remember(id, row.data, session, nodeCount);
    return new Room(id, session, data, new RoomRecords(this.db, id), this.now);
  }

  save(room: Room, insert = false): void {
    const nodeCount = room.session.game.size - 1;
    const persisted = insert ? 0 : this.cache.get(room.id)?.nodeCount;
    if (persisted === undefined) throw new Error("Load a match before saving changes.");
    const { config, ...snapshot } = room.session.header();
    const { actor, ply } = room.session.game.view(snapshot.head);
    const record: StoredRoom = { ...room.serialize(), snapshot, nodeCount, actor, ply };
    const data = JSON.stringify(record);
    const date = this.now();
    if (insert) {
      this.db.prepare("INSERT INTO matches (data, updated, id) VALUES (?, ?, ?)").run(data, date, room.id);
      this.db.prepare("INSERT INTO match_definitions VALUES (?, ?, ?)").run(room.id, config.game, JSON.stringify(config));
    } else {
      this.db.prepare("UPDATE matches SET data = ?, updated = ? WHERE id = ?").run(data, date, room.id);
    }
    const pending = room.session.game.eventsAfter(persisted);
    if (pending.length) {
      const insertNode = this.db.prepare("INSERT INTO match_nodes VALUES (?, ?, ?, ?)");
      for (const [index, node] of pending.entries()) {
        insertNode.run(room.id, persisted + index + 1, node.parent, JSON.stringify(node.event));
      }
    }
    const due = room.session.deadline;
    if (due !== null) this.db.prepare("INSERT OR REPLACE INTO match_deadlines VALUES (?, ?)").run(room.id, due);
    else this.db.prepare("DELETE FROM match_deadlines WHERE match_id = ?").run(room.id);
    this.remember(room.id, data, room.session, nodeCount);
  }

  /** Recover unfinished searches without replaying every stored game. */
  engineTurns(): string[] {
    const rows = this.db.prepare(`
      SELECT id FROM matches
      WHERE json_extract(data, '$.mode') = 'playing'
        AND json_extract(data, '$.rewind') IS NULL
        AND json_extract(data, '$.slots[' || json_extract(data, '$.actor') || '].engine') IS NOT NULL
      ORDER BY updated
    `).all() as { id: string }[];
    return rows.map(row => row.id);
  }

  due(now: number): readonly string[] {
    const rows = this.db.prepare("SELECT match_id AS id FROM match_deadlines WHERE due <= ? ORDER BY due LIMIT 100")
      .all(now) as { id: string }[];
    return rows.map(({ id }) => id);
  }

  deferDeadline(id: string, now: number): void {
    // Only reschedule the check. The session holds the actual clock and deadline.
    this.db.prepare("UPDATE match_deadlines SET due = ? WHERE match_id = ? AND due <= ?").run(now + 30_000, id, now);
  }
}
