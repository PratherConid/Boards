import type { EngineSettings, EngineStatus } from "../ai/types.js";
import type { NodeIndex } from "../core/game-tree.js";
import type { GameId, GameRequest } from "../games/catalog.js";
import type { TimeControl } from "./clock.js";
import type { Decision, MatchSnapshot } from "./session.js";

export interface AccountView {
  readonly name: string;
}

export const sessionParameter = "session";
export const matchIdBytes = 8;
export const validMatchId = new RegExp(`^[a-f0-9]{${2 * matchIdBytes}}$`);
export const maxMatchTitleLength = 80;

export interface SignInView {
  readonly user: AccountView;
  readonly sessionId: string;
}

export type SeatPlan = "open" | "host" | { readonly invite: string } | { readonly engine: EngineSettings };

export interface MatchSetup {
  readonly config: GameRequest;
  readonly title: string;
  readonly clock?: TimeControl;
}

export interface OnlineSetup extends MatchSetup {
  readonly seats: readonly SeatPlan[];
  readonly randomizeSeats: boolean;
  readonly listed: boolean;
}

export interface OnlineSeat {
  readonly engine?: EngineStatus;
  readonly label: string;
  readonly user: string | null;
  readonly reserved: boolean;
  readonly invited: string | null;
}

export interface RewindView {
  readonly proposal: number;
  readonly target: NodeIndex;
  readonly requestedBy: string;
  readonly waitingFor: readonly string[];
}

export interface ChatMessage {
  readonly by: string;
  readonly text: string;
  readonly time: number;
}

/** Shared by the directory, the activity stream and the open board. */
export interface MatchStatus {
  readonly id: string;
  readonly sequence: number;
  readonly mode: "waiting" | "playing" | "finished" | "cancelled";
  readonly tracked: boolean;
  readonly following: boolean;
  readonly request: "invitation" | "rewind" | "draw" | null;
  readonly occupied: number;
  readonly yourTurn: boolean;
  readonly ply: number;
}

export interface MatchListing extends MatchStatus {
  readonly title: string;
  readonly game: GameId;
  readonly seats: number;
}

export interface MatchDirectory {
  readonly user: AccountView | null;
  readonly matches: readonly MatchListing[];
}

export interface ActivityChange {
  readonly id: string;
  readonly match: MatchListing | null;
}

export type ActivityUpdate = { readonly active: readonly MatchListing[] } | ActivityChange;

export interface ArchivePage {
  readonly matches: readonly MatchListing[];
  readonly more: boolean;
}

/** The server also supplies live move permission in yourTurn and pending
 * answers in request. Seat numbers are offsets into this view's seats. */
export interface MatchActions {
  readonly join: readonly number[];
  readonly signInToJoin: readonly number[];
  readonly invite: readonly number[];
  readonly release: readonly number[];
  readonly invitation: readonly number[];
  readonly leave: boolean;
  readonly close: boolean;
  readonly resign: readonly number[];
  readonly rewind: boolean;
  readonly withdrawRewind: boolean;
  readonly offerDraw: boolean;
  readonly withdrawDraw: boolean;
  readonly vary: boolean;
  readonly follow: boolean;
  readonly unfollow: boolean;
  readonly chat: boolean;
}

export interface OnlineMatchView extends MatchStatus {
  readonly owner: string;
  readonly listed: boolean;
  readonly randomizeSeats: boolean;
  readonly revision: number;
  readonly serverTime: number;
  readonly viewerSeats: readonly number[];
  readonly actions: MatchActions;
  readonly previousMoveTarget: NodeIndex | null;
  readonly seats: readonly OnlineSeat[];
  readonly game: MatchSnapshot;
  readonly rewind: RewindView | null;
  readonly draw: { readonly offeredBy: string; readonly proposal: number } | null;
  readonly chat: readonly ChatMessage[];
  readonly chatVersion: number;
}

export interface OnlineMatchPatch extends Omit<OnlineMatchView, "game" | "chat"> {
  readonly kind: "tree-patch";
  readonly chat?: readonly ChatMessage[];
  readonly game: Omit<MatchSnapshot, "title" | "config" | "tree"> & {
    readonly start: number;
    readonly nodes: MatchSnapshot["tree"]["nodes"];
  };
}

export type MatchOverview = Omit<OnlineMatchView, "game">;

export interface MatchCursor {
  readonly after: number;
  readonly chatVersion?: number;
}

export function patchOverview(previous: MatchOverview, patch: OnlineMatchPatch): MatchOverview {
  const { game: _game, chat, kind: _kind, ...room } = patch;
  if (patch.id !== previous.id || (chat === undefined && patch.chatVersion !== previous.chatVersion)) {
    throw new Error("The match update needs a fresh snapshot.");
  }
  return { ...room, chat: chat ? mergeChat(previous, { chat, chatVersion: patch.chatVersion }) : previous.chat };
}

type ChatWindow = Pick<MatchOverview, "chat" | "chatVersion">;

/** A reconnect or POST may overlap messages that the reader has already loaded. */
export function mergeChat(previous: ChatWindow, incoming: ChatWindow): readonly ChatMessage[] {
  const overlap = incoming.chat.length - (incoming.chatVersion - previous.chatVersion);
  if (overlap < 0 || overlap >= previous.chat.length) return incoming.chat;
  if (incoming.chatVersion === previous.chatVersion) return previous.chat;
  return [...previous.chat, ...incoming.chat.slice(overlap)];
}

export function applyMatchPatch(previous: OnlineMatchView, patch: OnlineMatchPatch): OnlineMatchView {
  const { start, nodes, ...record } = patch.game;
  const earlier = previous.game.tree.nodes;
  if (!Number.isSafeInteger(start) || start < 0 || start > earlier.length
      || !Array.isArray(nodes) || start + nodes.length < earlier.length) {
    throw new Error("The match update needs a fresh snapshot.");
  }
  return {
    ...patchOverview(previous, patch), game: { ...previous.game, ...record, tree: { nodes: [...earlier.slice(0, start), ...nodes] } },
  };
}

export type MatchMutation =
  | { readonly kind: "play"; readonly decision: Decision }
  | { readonly kind: "resign"; readonly seat: number }
  | { readonly kind: "rewind"; readonly target?: NodeIndex }
  | { readonly kind: "vote"; readonly accept: boolean; readonly proposal: number }
  | { readonly kind: "offer-draw" }
  | { readonly kind: "cancel-draw"; readonly proposal: number }
  | { readonly kind: "answer-draw"; readonly proposal: number; readonly accept: boolean }
  | { readonly kind: "variation"; readonly parent: NodeIndex; readonly decision: Decision };

export interface MatchUpdate<View extends OnlineMatchView | OnlineMatchPatch = OnlineMatchView> {
  readonly match: View;
  readonly node?: NodeIndex;
}
