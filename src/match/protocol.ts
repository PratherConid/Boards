import type { NodeId } from "../core/game-tree.js";
import type { GameConfig } from "../games/catalog.js";
import type { Decision, MatchSnapshot } from "./session.js";

export interface AccountView {
  readonly name: string;
}

export const sessionParameter = "session";
export const maxMatchTitleLength = 80;

export interface SignInView {
  readonly user: AccountView;
  readonly sessionId: string;
}

export interface OnlineSeat {
  readonly label: string;
  readonly user: string | null;
  readonly reserved: boolean;
  readonly invited: string | null;
}

export interface RewindView {
  readonly proposal: number;
  readonly target: NodeId;
  readonly requestedBy: string;
  readonly waitingFor: readonly string[];
}

export interface ChatMessage {
  readonly by: string;
  readonly text: string;
  readonly time: number;
}

export interface MatchListing {
  readonly id: string;
  readonly title: string;
  readonly game: GameConfig["game"];
  readonly mode: "waiting" | "playing" | "finished" | "cancelled";
  readonly occupied: number;
  readonly seats: number;
  readonly mine: boolean;
  readonly invitation: boolean;
}

export interface OnlineMatchView {
  readonly id: string;
  readonly sequence: number;
  readonly owner: string;
  readonly listed: boolean;
  readonly randomizeSeats: boolean;
  readonly mode: MatchListing["mode"];
  readonly revision: number;
  readonly serverTime: number;
  readonly viewerSeat: number | null;
  readonly seats: readonly OnlineSeat[];
  readonly game: MatchSnapshot;
  readonly rewind: RewindView | null;
  readonly draw: { readonly offeredBy: string } | null;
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
  return { ...room, chat: chat ?? previous.chat };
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
  | { readonly kind: "resign" }
  | { readonly kind: "rewind"; readonly target: NodeId }
  | { readonly kind: "vote"; readonly accept: boolean; readonly proposal: number }
  | { readonly kind: "offer-draw" | "cancel-draw" }
  | { readonly kind: "answer-draw"; readonly accept: boolean }
  | { readonly kind: "variation"; readonly parent: NodeId; readonly decision: Decision };

export interface MatchUpdate<View extends OnlineMatchView | OnlineMatchPatch = OnlineMatchView> {
  readonly match: View;
  readonly node?: NodeId;
}
