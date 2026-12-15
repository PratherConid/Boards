import type { DatabaseSync } from "node:sqlite";
import type { ArchivePage, MatchListing } from "../match/protocol.js";
import type { User } from "./accounts.js";
import type { StoredRoom } from "./match-store.js";
import type { Room, RoomData } from "./room.js";

type Summary = Pick<RoomData, "sequence" | "slots" | "rewind" | "draw"> & {
  mode: MatchListing["mode"];
  actor: number | null;
  ply: number;
};

function describe(id: string, title: string, game: MatchListing["game"], data: Summary,
  user: User | undefined, following: boolean): MatchListing {
  const { slots, mode, actor, ply, sequence } = data;
  const mine = !!user && slots.some(slot => slot.user?.key === user.key);
  return {
    id, title, game, mode, ply, sequence, mine, following,
    occupied: slots.filter(slot => slot.user || slot.engine).length, seats: slots.length,
    invitation: mode === "waiting" && !!user && slots.some(slot => slot.invitation?.key === user.key),
    yourTurn: mode === "playing" && !data.rewind && actor !== null && !!user && slots[actor]?.user?.key === user.key,
    vote: !!data.rewind?.remaining.some(voter => voter.key === user?.key),
    drawOffer: mode === "playing" && mine && !!data.draw && data.draw.key !== user?.key,
  };
}

export function activityCard(room: Room, user: User): MatchListing | null {
  const following = room.records.follows(user);
  if (!room.mayView(user) || !(following || room.owner.key === user.key || room.invited(user) || room.seatsOf(user).length)) {
    return null;
  }
  const { title, game, head } = room.session;
  const { ply, actor } = game.view(head);
  return describe(room.id, title, room.session.config.game, { ...room.serialize(), ply, actor }, user, following);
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
    const filters = {
      active: "mode IN ('waiting', 'playing') AND (related OR following)",
      archive: "mode = 'finished' AND (related OR following)",
      recent: "mode != 'cancelled'",
    };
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
      SELECT id, game, data, following FROM rooms WHERE (listed OR related) AND ${filters[scope]}
      ORDER BY updated DESC, id LIMIT $limit OFFSET $offset
    `).all({ $key: user?.key ?? null, $limit: scope === "recent" ? 100 : scope === "archive" ? pageSize + 1 : -1,
      $offset: offset }) as unknown as Row[];
    return rows.map(({ id, game, data, following }) => {
      const room = JSON.parse(data) as StoredRoom;
      return describe(id, room.snapshot.title, game, room, user, Boolean(following));
    });
  }
}
