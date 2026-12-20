import type { DatabaseSync } from "node:sqlite";
import type { NodeIndex, RecordEvent, RecordedNode } from "../core/game-tree.js";
import { recordKey } from "../core/record.js";
import type { GameDefinition } from "../games/catalog.js";
import type { MutationRequest } from "../match/mutation.js";
import { MatchSession, type MatchHeader } from "../match/session.js";
import { transaction } from "./database.js";
import { HttpError } from "./errors.js";
import type { Room } from "./room.js";
import type { RoomData, RoomSummary } from "./room-state.js";

interface MatchRow { id: string; data: string }
interface NodeRow { node_id: number; parent: number; event: string }

export type MatchRequest = MutationRequest & { readonly actor: string };

type RestoreRoom = (id: string, session: MatchSession, data: RoomData) => Room;

export type StoredRoom = RoomSummary & {
  readonly snapshot: Omit<MatchHeader, "config">;
  readonly nodeCount: number;
};

export class MatchStore {
  private readonly cache = new Map<string, { source: string; session: MatchSession }>();

  constructor(private readonly db: DatabaseSync, private readonly now: () => number, private readonly restore: RestoreRoom) {}

  private remember({ id, session }: Room, source: string): void {
    this.cache.delete(id);
    this.cache.set(id, { source, session });
    if (this.cache.size > 64) this.cache.delete(this.cache.keys().next().value!);
  }

  private readNodes(id: string, expected: number): readonly RecordedNode[] {
    const rows = this.db.prepare("SELECT node_id, parent, event FROM match_nodes WHERE match_id = ? AND node_id <= ? ORDER BY node_id")
      .all(id, expected) as unknown as NodeRow[];
    if (rows.length !== expected || rows.some((row, index) => row.node_id !== index + 1)) {
      throw new Error(`Incomplete game history for match ${id}.`);
    }
    return rows.map(({ parent, event }) => ({ parent, event: JSON.parse(event) as RecordEvent }));
  }

  private readConfig(id: string): GameDefinition {
    const row = this.db.prepare("SELECT config FROM match_definitions WHERE match_id = ?").get(id) as { config: string } | undefined;
    if (!row) throw new Error(`Missing game definition for match ${id}.`);
    return JSON.parse(row.config) as GameDefinition;
  }

  private read(id: string) {
    const row = this.db.prepare("SELECT id, data FROM matches WHERE id = ?").get(id) as MatchRow | undefined;
    if (!row) throw new HttpError(404, "Match not found.");
    const data = JSON.parse(row.data) as StoredRoom;
    const { snapshot, nodeCount } = data;
    if (!Number.isSafeInteger(nodeCount) || nodeCount < 0) throw new HttpError(409, "Unsupported stored match format.");
    const cached = this.cache.get(id);
    const session = cached?.source === row.data ? cached.session
      : new MatchSession(this.readConfig(id), snapshot.title, { ...snapshot, tree: { nodes: this.readNodes(id, nodeCount) } });
    return { room: this.restore(id, session, data), source: row.data, nodeCount };
  }

  load(id: string): Room {
    const { room, source } = this.read(id);
    this.remember(room, source);
    return room;
  }

  create(room: Room): void {
    const source = transaction(this.db, () => this.write(room, null));
    this.remember(room, source);
  }

  /** A retry reads the original result and the current room without an edit.
   * The append boundary always comes from the row read under the write lock. */
  edit(id: string, apply: (room: Room) => NodeIndex | void, request?: MatchRequest) {
    const { source, ...commit } = transaction(this.db, () => {
      const { room, nodeCount, source } = this.read(id);
      const key = request && {
        actor: request.actor, id: request.requestId, fingerprint: recordKey([request.revision, request.action]),
      };
      if (key) {
        const receipt = this.db.prepare(`
          SELECT fingerprint, node FROM match_requests WHERE match_id = ? AND actor = ? AND id = ?
        `).get(id, key.actor, key.id) as { fingerprint: string; node: NodeIndex | null } | undefined;
        if (receipt) {
          if (receipt.fingerprint !== key.fingerprint) throw new HttpError(409, "That request ID was used with different data.");
          return { room, source, node: receipt.node ?? undefined, applied: false as const };
        }
      }

      // The session is mutable. Detach it before any changes so a rollback,
      // including a failed COMMIT, leaves no speculative state in the cache.
      this.cache.delete(id);
      const previousParticipants = room.participants();
      room.sequence++;
      const node = apply(room) ?? undefined;
      const saved = this.write(room, nodeCount);
      if (key) {
        this.db.prepare("INSERT INTO match_requests VALUES (?, ?, ?, ?, ?)")
          .run(id, key.actor, key.id, key.fingerprint, node ?? null);
      }
      return { room, source: saved, node, applied: true as const, previousParticipants };
    });
    this.remember(commit.room, source);
    return commit;
  }

  private write(room: Room, persisted: number | null): string {
    const nodeCount = room.session.game.size - 1;
    const { config, ...snapshot } = room.session.header();
    const record: StoredRoom = { ...room.summary(), snapshot, nodeCount };
    const data = JSON.stringify(record);
    const date = this.now();
    if (persisted === null) {
      this.db.prepare("INSERT INTO matches (data, updated, id) VALUES (?, ?, ?)").run(data, date, room.id);
      this.db.prepare("INSERT INTO match_definitions VALUES (?, ?, ?)").run(room.id, config.game, JSON.stringify(config));
    } else {
      this.db.prepare("UPDATE matches SET data = ?, updated = ? WHERE id = ?").run(data, date, room.id);
    }
    const start = persisted ?? 0;
    const pending = room.session.game.eventsAfter(start);
    if (pending.length) {
      const insertNode = this.db.prepare("INSERT INTO match_nodes VALUES (?, ?, ?, ?)");
      for (const [index, node] of pending.entries()) {
        insertNode.run(room.id, start + index + 1, node.parent, JSON.stringify(node.event));
      }
    }
    const due = room.session.deadline;
    if (due !== null) this.db.prepare("INSERT OR REPLACE INTO match_deadlines VALUES (?, ?)").run(room.id, due);
    else this.db.prepare("DELETE FROM match_deadlines WHERE match_id = ?").run(room.id);
    return data;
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
