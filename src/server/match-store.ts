import type { DatabaseSync } from "node:sqlite";
import type { RecordEvent, RecordedNode } from "../core/game-tree.js";
import type { GameConfig } from "../games/catalog.js";
import type { MatchListing } from "../match/protocol.js";
import { MatchSession, type MatchHeader } from "../match/session.js";
import type { User } from "./accounts.js";
import { HttpError } from "./errors.js";
import { Room } from "./room.js";

interface MatchRow { id: string; data: string }
interface ListingRow extends MatchRow { game: GameConfig["game"] }
interface NodeRow { node_id: number; parent: number; event: string }

type StoredRoom = ReturnType<Room["serialize"]> & {
  readonly snapshot: Omit<MatchHeader, "config">;
  readonly nodeCount: number;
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
    return new Room(id, session, data, this.now);
  }

  save(room: Room, insert = false): void {
    const nodeCount = room.session.game.size - 1;
    const persisted = insert ? 0 : this.cache.get(room.id)?.nodeCount;
    if (persisted === undefined) throw new Error("Load a match before saving changes.");
    const { config, ...snapshot } = room.session.header();
    const record: StoredRoom = { ...room.serialize(), snapshot, nodeCount };
    const data = JSON.stringify(record);
    const date = Date.now();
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

  due(now: number): readonly string[] {
    const rows = this.db.prepare("SELECT match_id AS id FROM match_deadlines WHERE due <= ? ORDER BY due LIMIT 100")
      .all(now) as { id: string }[];
    return rows.map(({ id }) => id);
  }

  deferDeadline(id: string, now: number): void {
    // Only reschedule the check. The session holds the actual clock and deadline.
    this.db.prepare("UPDATE match_deadlines SET due = ? WHERE match_id = ? AND due <= ?").run(now + 30_000, id, now);
  }

  listing(user?: User): MatchListing[] {
    const key = user?.key ?? null;
    const rows = this.db.prepare(`
      SELECT id, data, match_definitions.game FROM matches
      JOIN match_definitions ON match_definitions.match_id = matches.id
      WHERE (json_extract(data, '$.listed') = 1 AND COALESCE(json_extract(data, '$.cancelled'), 0) = 0)
        OR json_extract(data, '$.owner.key') = ?
        OR EXISTS (SELECT 1 FROM json_each(data, '$.slots') AS slot
          WHERE json_extract(slot.value, '$.user.key') = ? OR json_extract(slot.value, '$.invitation.key') = ?)
      ORDER BY json_extract(data, '$.mode') = 'waiting' AND EXISTS (SELECT 1 FROM json_each(data, '$.slots') AS slot
        WHERE json_extract(slot.value, '$.invitation.key') = ?) DESC, updated DESC
      LIMIT 100
    `).all(key, key, key, key) as unknown as ListingRow[];
    return rows.map(row => {
      const data = JSON.parse(row.data) as StoredRoom;
      return {
        id: row.id, title: data.snapshot.title, game: row.game, mode: data.mode,
        occupied: data.slots.filter(slot => slot.user).length, seats: data.slots.length,
        mine: !!user && data.slots.some(slot => slot.user?.key === user.key),
        invitation: data.mode === "waiting" && !!user && data.slots.some(slot => slot.invitation?.key === user.key),
      };
    });
  }
}
