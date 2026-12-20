import type { EngineSettings } from "../ai/types.js";
import type { MatchStatus } from "../match/protocol.js";
import type { User } from "./accounts.js";

export interface Slot {
  readonly engine?: EngineSettings;
  readonly fallbacks?: readonly { revision: number; node: number; settings: EngineSettings }[];
  readonly user: User | null;
  readonly invitation: User | null;
}

export interface PendingRewind {
  readonly proposal: number;
  readonly target: number;
  readonly requester: User;
  readonly remaining: readonly User[];
}

export interface PendingDraw {
  readonly proposal: number;
  readonly requester: User;
}

export interface RoomSetup {
  readonly owner: User;
  readonly listed: boolean;
  readonly randomizeSeats?: boolean;
  readonly slots: readonly Slot[];
}

export interface RoomData extends RoomSetup {
  readonly sequence: number;
  readonly rewind: PendingRewind | null;
  readonly draw: PendingDraw | null;
  readonly cancelled?: boolean;
}

/** Directory entries carry the facts needed to compute viewer status without
 * replaying a game. A live room always derives them from its own session. */
export interface RoomSummary extends RoomData {
  readonly mode: MatchStatus["mode"];
  readonly actor: number | null;
  readonly ply: number;
  readonly resigned?: readonly number[];
  readonly allowDraw?: boolean;
}
