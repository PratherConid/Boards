import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { outputPath } from "../project-paths.js";

export function openDatabase(filename: string): DatabaseSync {
  if (filename !== ":memory:") {
    filename = outputPath(filename);
    for (const suffix of ["-journal", "-wal", "-shm"]) outputPath(filename + suffix);
    mkdirSync(dirname(filename), { recursive: true });
  }
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS accounts (
      account_key TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      salt BLOB NOT NULL,
      password_hash BLOB NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      account_key TEXT NOT NULL REFERENCES accounts(account_key) ON DELETE CASCADE,
      expires INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires);
    CREATE TABLE IF NOT EXISTS matches (
      id TEXT PRIMARY KEY,
      data TEXT NOT NULL,
      updated INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS recent_matches ON matches(updated DESC);
    CREATE TABLE IF NOT EXISTS match_definitions (
      match_id TEXT PRIMARY KEY REFERENCES matches(id) ON DELETE CASCADE,
      game TEXT NOT NULL,
      config TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS match_nodes (
      match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
      node_id INTEGER NOT NULL CHECK (node_id > 0),
      parent INTEGER NOT NULL CHECK (parent >= 0 AND parent < node_id),
      event TEXT NOT NULL,
      PRIMARY KEY (match_id, node_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS match_follows (
      match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
      account_key TEXT NOT NULL REFERENCES accounts(account_key) ON DELETE CASCADE,
      PRIMARY KEY (match_id, account_key)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS account_follows ON match_follows(account_key, match_id);
    CREATE TABLE IF NOT EXISTS match_messages (
      match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
      number INTEGER NOT NULL,
      author TEXT NOT NULL,
      text TEXT NOT NULL,
      time INTEGER NOT NULL,
      PRIMARY KEY (match_id, number)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS recent_messages ON match_messages(match_id, author, time);
    CREATE TABLE IF NOT EXISTS match_deadlines (
      match_id TEXT PRIMARY KEY REFERENCES matches(id) ON DELETE CASCADE,
      due INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS upcoming_deadlines ON match_deadlines(due);
    CREATE TABLE IF NOT EXISTS match_requests (
      match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
      actor TEXT NOT NULL REFERENCES accounts(account_key),
      id TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      node INTEGER,
      PRIMARY KEY (match_id, actor, id)
    ) STRICT;
  `);
  return db;
}

export function transaction<T>(db: DatabaseSync, apply: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = apply();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    // Some SQLite failures already roll back the transaction.
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}
