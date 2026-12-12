import type { DatabaseSync } from "node:sqlite";
import type { ChatMessage } from "../match/protocol.js";
import type { User } from "./accounts.js";
import { HttpError, requiredString } from "./errors.js";

const pageSize = 50;

/** Per-room records kept outside the position snapshot and game revision. */
export class RoomRecords {
  constructor(private readonly db: DatabaseSync, private readonly id: string) {}

  follows(user: User | undefined): boolean {
    return !!user && !!this.db.prepare("SELECT 1 FROM match_follows WHERE match_id = ? AND account_key = ?")
      .get(this.id, user.key);
  }

  follow(user: User, value: boolean): boolean {
    const sql = value ? "INSERT OR IGNORE INTO match_follows VALUES (?, ?)"
      : "DELETE FROM match_follows WHERE match_id = ? AND account_key = ?";
    return Boolean(this.db.prepare(sql).run(this.id, user.key).changes);
  }

  followers(): string[] {
    const rows = this.db.prepare("SELECT account_key FROM match_follows WHERE match_id = ?")
      .all(this.id) as { account_key: string }[];
    return rows.map(row => row.account_key);
  }

  get chatVersion(): number {
    const row = this.db.prepare("SELECT coalesce(max(number), 0) AS count FROM match_messages WHERE match_id = ?")
      .get(this.id) as { count: number };
    return row.count;
  }

  /** Message numbers start at one. A page ends at the given inclusive number. */
  messages(through: number, after = 0): ChatMessage[] {
    return this.db.prepare(`
      SELECT author AS "by", text, time FROM match_messages
      WHERE match_id = ? AND number > ? AND number <= ? ORDER BY number
    `).all(this.id, Math.max(after, through - pageSize), through) as unknown as ChatMessage[];
  }

  append(user: User, value: unknown, now: number): void {
    const text = requiredString(value, 600, "message").trim();
    const recent = this.db.prepare(`
      SELECT count(*) AS count FROM match_messages WHERE match_id = ? AND author = ? AND time > ?
    `).get(this.id, user.name, now - 10_000) as { count: number };
    if (recent.count >= 6) throw new HttpError(429, "Chat is busy. Wait a few seconds before sending another message.");
    this.db.prepare("INSERT INTO match_messages VALUES (?, ?, ?, ?, ?)")
      .run(this.id, this.chatVersion + 1, user.name, text, now);
  }
}
