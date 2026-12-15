import type { Checkpoint } from "../ai/evaluators.js";
import type { EngineChoice, SeatEngines } from "../ai/protocol.js";
import type { NodeIndex } from "../core/game-tree.js";
import type { ChatMessage } from "../match/protocol.js";
import type { Decision, MatchSession } from "../match/session.js";
import { RandomSelfPlay } from "../match/self-play.js";

export interface MatchChat {
  readonly id: string;
  readonly messages: readonly ChatMessage[];
  readonly canChat: boolean;
  readonly earlierMessages: number;
  sendChat(text: string): Promise<void>;
  loadEarlier?(): Promise<void>;
}

export interface LocalAI {
  players: readonly (EngineChoice | null)[];
  checkpoints?: readonly Checkpoint[];
}

export interface MatchAccess extends MatchChat {
  readonly online: boolean;
  readonly engines?: SeatEngines;
  /** Every open game can use private checkpoints. Only local games own seat assignments. */
  readonly localAI: Partial<LocalAI>;
  readonly session: MatchSession;
  readonly names?: readonly (string | null)[];
  readonly notice?: string;
  readonly pendingRewindTarget?: NodeIndex;
  clockTime(): number;
  tick?(): boolean;
  startSelfPlay?(from: NodeIndex): RandomSelfPlay;
  canPlay(seat: number): boolean;
  readonly resignableSeats: readonly number[];
  rewindTarget(viewed: NodeIndex): NodeIndex | null;
  canVary(): boolean;
  submit(revision: number, decision: Decision): Promise<void>;
  vary(parent: NodeIndex, decision: Decision): Promise<NodeIndex>;
  /** A completed rewind returns its settled node. A pending vote has no node yet. */
  rewind(revision: number, target: NodeIndex): Promise<NodeIndex | undefined>;
  resign(revision: number, seat: number): Promise<void>;
  agreeDraw?(revision: number): Promise<void>;
}

export class LocalMatch implements MatchAccess {
  readonly online = false;

  readonly localAI: LocalAI;

  constructor(readonly id: string, readonly session: MatchSession, ai?: LocalAI) {
    this.localAI = ai ?? { players: session.game.info.seats.map(() => null) };
  }

  get engines() { return this.localAI.players; }

  get names() {
    return this.engines.map((engine, index) => engine ? this.session.game.info.seats[index] + " AI" : null);
  }

  canPlay(): boolean { return true; }
  get resignableSeats(): readonly number[] {
    const actor = this.session.game.view(this.session.head).actor;
    return actor === null ? [] : [actor];
  }
  rewindTarget(viewed: NodeIndex): NodeIndex | null {
    return this.session.game.canRewind(this.session.head, viewed) ? viewed : null;
  }
  readonly messages: ChatMessage[] = [];
  readonly earlierMessages = 0;
  readonly canChat = true;
  async sendChat(text: string): Promise<void> {
    this.messages.push({ by: "Local", text, time: Date.now() });
  }
  canVary(): boolean { return true; }
  clockTime(): number { return Date.now(); }
  activate(): void {
    if (!this.session.expireClock()) this.session.startClock();
  }
  tick(): boolean { return this.session.expireClock(); }
  startSelfPlay(from: NodeIndex): RandomSelfPlay { return new RandomSelfPlay(this.session, from); }

  async submit(revision: number, decision: Decision): Promise<void> {
    this.session.submit(revision, decision);
  }

  async vary(parent: NodeIndex, decision: Decision): Promise<NodeIndex> {
    return this.session.variation(parent, decision);
  }

  async rewind(revision: number, target: NodeIndex): Promise<NodeIndex> {
    return this.session.rewind(revision, target);
  }

  async resign(revision: number, seat: number): Promise<void> {
    this.session.resign(revision, seat);
  }

  async agreeDraw(revision: number): Promise<void> {
    this.session.agreeDraw(revision);
  }
}
