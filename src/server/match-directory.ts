import type { DatabaseSync } from "node:sqlite";
import type { ArchivePage, MatchListing } from "../match/protocol.js";
import type { User } from "./accounts.js";
import type { StoredRoom } from "./match-store.js";
import { matchStatus, type Room, type RoomSummary } from "./room.js";

function describe(id: string, title: string, game: MatchListing["game"], data: RoomSummary,
  user: User | undefined, following: boolean): MatchListing {
  return { ...matchStatus(id, data, user, following), title, game, seats: data.slots.length };
}

export function activityCard(room: Room, user: User): MatchListing | null {
  const following = room.records.follows(user);
  if (!room.mayView(user)) return null;
  const card = describe(room.id, room.session.title, room.session.config.game, room.serialize(), user, following);
  return card.tracked ? card : null;
}

interface Row { id: string; game: MatchListing["game"]; data: string; following: number }

const pageSize = 25;

export class Directory {
  constructor(private readonly db: DatabaseSync) {}

  recent(user?: User): MatchListing[] { return this.list("recent", user); }
  active(user: User): MatchListing[] { return this.list("active", user); }

  archive(user: User, offset: number): ArchivePage {
    const rows = this.list("archive", user, offset);
    return { matches: rows.slice(0, pageSize), more: rows.length > pageSize };
  }

  private list(scope: "active" | "archive" | "recent", user?: User, offset = 0): MatchListing[] {
    const status = scope === "archive" ? "mode = 'finished'" : "mode IN ('waiting', 'playing')";
    const membership = scope === "recent" ? "" : "AND (related OR following)";
    // Following never grants access. Apply visibility and account filters before paging.
    const rows = this.db.prepare(`
      WITH rooms AS (
        SELECT m.id, m.data, d.game, m.updated,
          json_extract(m.data, '$.mode') AS mode, json_extract(m.data, '$.listed') AS listed,
          f.account_key IS NOT NULL AS following,
          (json_extract(m.data, '$.owner.key') = $key OR EXISTS (
            SELECT 1 FROM json_each(m.data, '$.slots') AS slot
            WHERE json_extract(slot.value, '$.user.key') = $key OR json_extract(slot.value, '$.invitation.key') = $key
          )) AS related
        FROM matches m JOIN match_definitions d ON d.match_id = m.id
        LEFT JOIN match_follows f ON f.match_id = m.id AND f.account_key = $key
      )
      SELECT id, game, data, following FROM rooms WHERE (listed OR related) AND ${status} ${membership}
      ORDER BY updated DESC, id LIMIT $limit OFFSET $offset
    `).all({ $key: user?.key ?? null, $limit: scope === "recent" ? 100 : scope === "archive" ? pageSize + 1 : -1,
      $offset: offset }) as unknown as Row[];
    return rows.map(({ id, game, data, following }) => {
      const room = JSON.parse(data) as StoredRoom;
      return describe(id, room.snapshot.title, game, room, user, Boolean(following));
    });
  }
}
