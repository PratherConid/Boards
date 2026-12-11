import type { NodeId, RecordedNode, TreeRecord } from "../core/game-tree.js";
import { actionVersion, type ActionId, type Move } from "../core/move.js";
import { openGame, restoreGame, validateVersions, type GameConfig, type OpenGame, type SavedGame } from "../games/catalog.js";
import { clockDeadline, initialClock, readClock, switchClock, type ClockSnapshot, type TimeControl } from "./clock.js";

export type Decision = Move | readonly ActionId[];

export interface MatchSnapshot extends SavedGame {
  readonly revision: number;
  readonly clock?: ClockSnapshot;
}

export type MatchHeader = Omit<MatchSnapshot, "tree">;

type SessionRecord = Pick<SavedGame, "rulesVersion" | "actionVersion"> & {
  tree: TreeRecord; head: NodeId; revision?: number; clock?: ClockSnapshot;
};

function revision(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("Invalid saved match revision.");
  return value;
}

export class MatchSession {
  private position: NodeId;
  private version: number;
  private timing?: ClockSnapshot;
  readonly game: OpenGame;

  constructor(readonly config: GameConfig, readonly title: string, saved?: SessionRecord, clock?: TimeControl) {
    if (saved) {
      this.game = restoreGame({
        version: 1, title, config, tree: saved.tree, head: saved.head,
        rulesVersion: saved.rulesVersion, actionVersion: saved.actionVersion,
      });
      this.position = saved.head;
      this.version = revision(saved.revision ?? 0);
    } else {
      this.game = openGame(config);
      this.position = this.game.settlePending(0);
      this.version = 0;
    }
    const seats = this.game.info.seats.length;
    this.timing = saved?.clock !== undefined ? this.validClock(saved.clock, this.head)
      : clock ? initialClock(clock, seats) : undefined;
  }

  get head(): NodeId {
    return this.position;
  }

  get revision(): number {
    return this.version;
  }

  get clock(): ClockSnapshot | undefined { return this.timing; }
  get deadline(): number | null { return clockDeadline(this.timing); }

  private validClock(clock: ClockSnapshot, node: NodeId): ClockSnapshot {
    if (!clock || typeof clock !== "object") throw new Error("Invalid saved match clock.");
    const checked = readClock(clock, this.game.info.seats.length);
    if (checked.running && checked.running.seat !== this.game.view(node).actor) {
      throw new Error("The saved match clock belongs to a different turn.");
    }
    return checked;
  }

  private check(expected: number) {
    if (expected !== this.version) throw new Error("This position has changed. Review the current board and try again.");
  }

  startClock(now = Date.now()): boolean {
    if (!this.timing || this.timing.running) return false;
    if (!this.game.isDecision(this.head)) return false;
    const actor = this.game.view(this.head).actor!;
    this.timing = switchClock(this.timing, actor, now);
    return true;
  }

  pauseClock(now = Date.now()): void {
    if (this.timing?.running) this.timing = switchClock(this.timing, null, now);
  }

  expireClock(now = Date.now()): boolean {
    const deadline = this.deadline;
    if (deadline === null || now < deadline) return false;
    this.position = this.game.timeout(this.head, this.timing!.running!.seat);
    this.advanceClock(now);
    this.version++;
    return true;
  }

  private advanceClock(now: number, increment?: number): void {
    if (this.timing?.running) this.timing = switchClock(this.timing, this.game.view(this.head).actor, now, increment);
  }

  submit(expected: number, decision: Decision, now = Date.now()): NodeId {
    this.check(expected);
    if (this.expireClock(now)) return this.head;
    const actor = this.timing?.running?.seat;
    this.position = this.game.branch(this.position, decision);
    this.advanceClock(now, actor);
    this.version++;
    return this.position;
  }

  resign(expected: number, actor: number, now = Date.now()): NodeId {
    this.check(expected);
    if (this.expireClock(now)) return this.head;
    this.position = this.game.resign(this.position, actor);
    this.advanceClock(now);
    this.version++;
    return this.position;
  }

  agreeDraw(expected: number, now = Date.now()): NodeId {
    this.check(expected);
    if (this.expireClock(now)) return this.head;
    this.position = this.game.agreeDraw(this.position);
    this.advanceClock(now);
    this.version++;
    return this.position;
  }

  rewind(expected: number, target: NodeId, now = Date.now()): NodeId {
    this.check(expected);
    if (this.expireClock(now)) return this.head;
    this.position = this.game.rewind(this.position, target);
    this.advanceClock(now);
    this.version++;
    return this.position;
  }

  variation(parent: NodeId, decision: Decision): NodeId {
    return this.game.branch(parent, decision);
  }

  invalidate(expected: number): void {
    this.check(expected);
    this.version++;
  }

  synchronize(saved: MatchSnapshot): boolean {
    return this.synchronizeAfter(saved, 0, saved.tree.nodes);
  }

  synchronizeAfter(saved: Omit<MatchHeader, "title" | "config">, start: NodeId, nodes: readonly RecordedNode[]): boolean {
    const nextRevision = revision(saved.revision);
    if (nextRevision < this.revision) return true;
    validateVersions(this.game, saved);
    if (!Array.isArray(nodes) || !Number.isSafeInteger(saved.head) || saved.head < 0 || saved.head > start + nodes.length) return false;
    let clock: ClockSnapshot | undefined;
    if (!this.game.synchronizeAfter(start, nodes, () => {
      clock = saved.clock === undefined ? undefined : this.validClock(saved.clock, saved.head);
    })) return false;
    this.timing = clock;
    this.position = saved.head;
    this.version = nextRevision;
    return true;
  }

  header(): MatchHeader {
    return {
      version: 1, title: this.title, config: this.config, head: this.head, revision: this.revision,
      rulesVersion: this.game.info.version, actionVersion,
      ...(this.timing && { clock: this.timing }),
    };
  }

  snapshot(): MatchSnapshot { return { ...this.header(), tree: this.game.record() }; }
}
