import type { DatabaseSync } from "node:sqlite";
import type { RecordEvent, RecordedNode, TreeRecord } from "../core/game-tree.js";
import type { GameConfig } from "../games/catalog.js";
import type { MatchListing } from "../match/protocol.js";
import { MatchSession, type MatchHeader } from "../match/session.js";
import type { User } from "./accounts.js";
import { HttpError } from "./errors.js";
import { Room, type RoomData } from "./room.js";

interface MatchRow { id: string; data: string; game?: GameConfig["game"] | null }
interface NodeRow { node_id: number; parent: number; event: string }

interface StoredRoom extends RoomData {
  readonly snapshot: Omit<MatchHeader, "config"> & { readonly config?: GameConfig; readonly tree?: TreeRecord };
  readonly nodeCount?: number;
}

export class MatchStore {
  private readonly cache = new Map<string, { source: string; session: MatchSession; nodeCount: number; defined: boolean }>();

  constructor(private readonly db: DatabaseSync, private readonly now: () => number) {}

  private remember(id: string, source: string, session: MatchSession, nodeCount: number, defined: boolean): void {
    this.cache.delete(id);
    this.cache.set(id, { source, session, nodeCount, defined });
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

  private hydrate(row: MatchRow, data: StoredRoom): Room {
    const cached = this.cache.get(row.id);
    const { snapshot } = data;
    const nodeCount = snapshot.tree ? 0 : data.nodeCount ?? 0;
    let session = cached?.source === row.data ? cached.session : undefined;
    if (!session) {
      const tree = snapshot.tree ?? { nodes: this.readNodes(row.id, nodeCount) };
      session = new MatchSession(snapshot.config ?? this.readConfig(row.id), snapshot.title, { ...snapshot, tree });
    }
    this.remember(row.id, row.data, session, nodeCount, snapshot.config === undefined);
    return new Room(row.id, session, data, this.now);
  }

  load(id: string): Room {
    const row = this.db.prepare("SELECT id, data FROM matches WHERE id = ?").get(id) as MatchRow | undefined;
    if (!row) throw new HttpError(404, "Match not found.");
    return this.hydrate(row, JSON.parse(row.data) as StoredRoom);
  }

  save(room: Room, insert = false): void {
    const nodeCount = room.session.game.size - 1;
    const cached = this.cache.get(room.id);
    const persisted = cached?.nodeCount ?? 0;
    const { config, ...snapshot } = room.session.header();
    const record: StoredRoom = { ...room.serialize(), snapshot, nodeCount };
    const data = JSON.stringify(record);
    const date = Date.now();
    if (insert) this.db.prepare("INSERT INTO matches (data, updated, id) VALUES (?, ?, ?)").run(data, date, room.id);
    else this.db.prepare("UPDATE matches SET data = ?, updated = ? WHERE id = ?").run(data, date, room.id);
    if (!cached?.defined) {
      this.db.prepare("INSERT OR IGNORE INTO match_definitions VALUES (?, ?, ?)").run(room.id, config.game, JSON.stringify(config));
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
    this.remember(room.id, data, room.session, nodeCount, true);
  }

  due(now: number): readonly string[] {
    const rows = this.db.prepare("SELECT match_id AS id FROM match_deadlines WHERE due <= ? ORDER BY due LIMIT 100")
      .all(now) as { id: string }[];
    return rows.map(({ id }) => id);
  }

  listing(user?: User): MatchListing[] {
    const key = user?.key ?? null;
    const rows = this.db.prepare(`
      SELECT id, data, match_definitions.game FROM matches
      LEFT JOIN match_definitions ON match_definitions.match_id = matches.id
      WHERE (json_extract(data, '$.listed') = 1 AND COALESCE(json_extract(data, '$.cancelled'), 0) = 0)
        OR json_extract(data, '$.owner.key') = ?
        OR EXISTS (SELECT 1 FROM json_each(data, '$.slots') AS slot
          WHERE json_extract(slot.value, '$.user.key') = ? OR json_extract(slot.value, '$.invitation.key') = ?)
      ORDER BY json_extract(data, '$.mode') = 'waiting' AND EXISTS (SELECT 1 FROM json_each(data, '$.slots') AS slot
        WHERE json_extract(slot.value, '$.invitation.key') = ?) DESC, updated DESC
      LIMIT 100
    `).all(key, key, key, key) as unknown as MatchRow[];
    return rows.map(row => {
      const data = JSON.parse(row.data) as StoredRoom;
      const mode = data.mode ?? this.hydrate(row, data).mode;
      return {
        id: row.id, title: data.snapshot.title, game: row.game ?? data.snapshot.config!.game, mode,
        occupied: data.slots.filter(slot => slot.user).length, seats: data.slots.length,
        mine: !!user && data.slots.some(slot => slot.user?.key === user.key),
        invitation: mode === "waiting" && !!user && data.slots.some(slot => slot.invitation?.key === user.key),
      };
    });
  }
}
