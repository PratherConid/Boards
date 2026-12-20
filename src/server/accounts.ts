import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { accountNameLength, maxPasswordLength } from "../match/protocol.js";
import { requiredString } from "../match/input.js";
import { HttpError } from "./errors.js";

export interface User {
  readonly key: string;
  readonly name: string;
}

interface AccountRow extends User {
  readonly salt: Uint8Array;
  readonly password_hash: Uint8Array;
}

const tokenAge = 7 * 24 * 60 * 60 * 1000;
const attemptsWindow = 60_000;
const cookiePrefix = "boards_session_";
const tokenKey = (token: string) => createHash("sha256").update(token).digest("hex");
const sessionId = (token: string) => createHash("sha256").update("boards:session:").update(token).digest("hex").slice(0, 32);
const dummySalt = randomBytes(16);

function accountKey(name: string): string {
  const { min, max } = accountNameLength;
  if (name.length < min || name.length > max || !/^[a-z0-9_-]+$/i.test(name)) {
    throw new HttpError(400, `Use ${min}–${max} letters, numbers, underscores, or hyphens for the username.`);
  }
  return name.toLowerCase();
}

function hashPassword(password: string, salt: Uint8Array): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 32, { N: 1 << 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }, (error, hash) =>
      error ? reject(error) : resolve(hash));
  });
}

export function sessionToken(cookies: string | undefined, id: string | null): string | undefined {
  if (!cookies || !id || !/^[a-f0-9]{32}$/.test(id)) return undefined;
  const prefix = cookiePrefix + id + "=";
  const cookie = cookies.split(";").map(part => part.trim()).find(part => part.startsWith(prefix));
  const token = cookie?.slice(prefix.length);
  return token && /^[A-Za-z0-9_-]{43}$/.test(token) && sessionId(token) === id ? token : undefined;
}

export function sessionCookie(token: string, secure: boolean, expire = false): string {
  const maxAge = expire ? 0 : tokenAge / 1000;
  return `${cookiePrefix}${sessionId(token)}=${expire ? "" : token}; Path=/api; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}

export function findAccount(db: DatabaseSync, name: string): User {
  const user = db.prepare("SELECT account_key AS key, display_name AS name FROM accounts WHERE account_key = ?")
    .get(accountKey(name)) as User | undefined;
  if (!user) throw new HttpError(404, "Unknown account.");
  return user;
}

export class Accounts {
  private readonly attempts = new Map<string, { until: number; count: number }>();

  constructor(private readonly db: DatabaseSync) {}

  private throttle(address: string, key: string) {
    const now = Date.now();
    if (this.attempts.size > 4096) {
      for (const [target, value] of this.attempts) if (value.until <= now) this.attempts.delete(target);
      if (this.attempts.size > 4096) throw new HttpError(429, "Too many login requests. Try again in a minute.");
    }
    for (const [limitKey, max] of [[`ip:${address}`, 32], [`user:${key}`, 10]] as const) {
      let entry = this.attempts.get(limitKey);
      if (!entry || entry.until <= now) {
        entry = { until: now + attemptsWindow, count: 0 };
        this.attempts.set(limitKey, entry);
      }
      if (++entry.count > max) throw new HttpError(429, "Too many login requests. Try again in a minute.");
    }
  }

  lookup(token: string | undefined): User | undefined {
    if (!token) return undefined;
    return this.db.prepare(`
      SELECT accounts.account_key AS key, display_name AS name
      FROM sessions JOIN accounts USING(account_key)
      WHERE token_hash = ? AND expires > ?
    `).get(tokenKey(token), Date.now()) as User | undefined;
  }

  async authenticate(mode: "register" | "login", name: string, secret: string, address: string) {
    const key = accountKey(name);
    const password = requiredString(secret, maxPasswordLength, "password");
    this.throttle(address, key);
    if (mode === "register") {
      if (password.length < 8) throw new HttpError(400, "Use at least 8 characters for the password.");
      const salt = randomBytes(16);
      const hash = await hashPassword(password, salt);
      const result = this.db.prepare("INSERT OR IGNORE INTO accounts VALUES (?, ?, ?, ?)").run(key, name, salt, hash);
      if (!result.changes) throw new HttpError(409, "That username is already registered.");
    } else {
      const row = this.db.prepare(`
        SELECT account_key AS key, display_name AS name, salt, password_hash
        FROM accounts WHERE account_key = ?
      `).get(key) as unknown as AccountRow | undefined;
      const hash = await hashPassword(password, row?.salt ?? dummySalt);
      if (!row || !timingSafeEqual(hash, row.password_hash)) throw new HttpError(401, "Incorrect username or password.");
    }
    const token = randomBytes(32).toString("base64url");
    const now = Date.now();
    this.db.prepare("DELETE FROM sessions WHERE expires <= ?").run(now);
    this.db.prepare("INSERT INTO sessions VALUES (?, ?, ?)").run(tokenKey(token), key, now + tokenAge);
    return { token, sessionId: sessionId(token), user: findAccount(this.db, key) };
  }

  logout(token: string | undefined): void {
    if (token) this.db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenKey(token));
  }
}
