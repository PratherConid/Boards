import type { NodeIndex, RecordedNode } from "../core/game-tree.js";
import { randomToken } from "../core/id.js";
import type { ActionId, Move } from "../core/move.js";
import { gameConfigKey, gameRecordHeader, openGame, restoreGameState, validateVersions, type GameDefinition, type GameRequest, type OpenGame, type SavedGame } from "../games/catalog.js";
import { clockDeadline, initialClock, readClock, switchClock, type ClockSnapshot, type TimeControl } from "./clock.js";

export type Decision = Move | readonly ActionId[];

/** The clock can end a turn before the submitted move reaches the rules. */
export interface Submission {
  readonly kind: "move" | "timeout";
  readonly node: NodeIndex;
}

export interface MatchSnapshot extends SavedGame {
  readonly revision: number;
  readonly clock?: ClockSnapshot;
}

export type MatchHeader = Omit<MatchSnapshot, "tree">;

type SessionRecord = Omit<MatchSnapshot, "config" | "title">;

function revision(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("Invalid saved match revision.");
  return value;
}

function lineage(value: string | undefined, fallback?: string): string {
  if (value === undefined) return fallback ?? randomToken();
  if (typeof value !== "string" || !value.trim() || value !== value.trim()) throw new Error("Invalid game lineage.");
  return value;
}

export class MatchSession {
  private position: NodeIndex;
  private version: number;
  private origin: string;
  private timing?: ClockSnapshot;
  private readonly definitionKey: string;
  get config(): GameDefinition { return this.game.config; }
  readonly game: OpenGame;

  constructor(config: GameRequest, readonly title: string, saved?: SessionRecord, clock?: TimeControl) {
    this.game = openGame(config);
    this.definitionKey = gameConfigKey(this.config);
    this.origin = lineage(saved?.lineage);
    if (saved) {
      restoreGameState(this.game, saved);
      this.position = saved.head;
      this.version = revision(saved.revision);
    } else {
      this.position = this.game.settlePending(0);
      this.version = 0;
    }
    const seats = this.game.info.seats.length;
    this.timing = saved?.clock !== undefined ? this.validClock(saved.clock, this.head)
      : clock ? initialClock(clock, seats) : undefined;
  }

  static restore(snapshot: MatchSnapshot): MatchSession {
    return new MatchSession(snapshot.config, snapshot.title, snapshot);
  }

  static fromRecord(record: SavedGame): MatchSession {
    return MatchSession.restore({ ...record, revision: 0 });
  }

  get head(): NodeIndex {
    return this.position;
  }

  get revision(): number {
    return this.version;
  }

  get clock(): ClockSnapshot | undefined { return this.timing; }
  get deadline(): number | null { return clockDeadline(this.timing); }

  private validClock(clock: ClockSnapshot, node: NodeIndex): ClockSnapshot {
    if (!clock || typeof clock !== "object") throw new Error("Invalid saved match clock.");
    const checked = readClock(clock, this.game.info.seats.length);
    const status = this.game.status(node);
    if (checked.running && (status.kind !== "decision" || checked.running.seat !== status.actor)) {
      throw new Error("The saved match clock belongs to a different turn.");
    }
    return checked;
  }

  private check(expected: number) {
    if (expected !== this.version) throw new Error("This position has changed. Review the current board and try again.");
  }

  startClock(now = Date.now()): boolean {
    if (!this.timing || this.timing.running) return false;
    const status = this.game.status(this.head);
    if (status.kind !== "decision") return false;
    this.timing = switchClock(this.timing, status.actor, now);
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
    if (this.timing?.running) this.timing = switchClock(this.timing, this.game.actor(this.head), now, increment);
  }

  submit(expected: number, decision: Decision, now = Date.now()): Submission {
    this.check(expected);
    if (this.expireClock(now)) return { kind: "timeout", node: this.head };
    const actor = this.timing?.running?.seat;
    this.position = this.game.branch(this.position, decision);
    this.advanceClock(now, actor);
    this.version++;
    return { kind: "move", node: this.position };
  }

  resign(expected: number, actor: number, now = Date.now()): NodeIndex {
    this.check(expected);
    if (this.expireClock(now)) return this.head;
    this.position = this.game.resign(this.position, actor);
    this.advanceClock(now);
    this.version++;
    return this.position;
  }

  agreeDraw(expected: number, now = Date.now()): NodeIndex {
    this.check(expected);
    if (this.expireClock(now)) return this.head;
    this.position = this.game.agreeDraw(this.position);
    this.advanceClock(now);
    this.version++;
    return this.position;
  }

  rewind(expected: number, target: NodeIndex, now = Date.now()): NodeIndex {
    this.check(expected);
    if (this.expireClock(now)) return this.head;
    const wasFinished = this.game.status(this.head).kind === "terminal";
    this.position = this.game.rewind(this.position, target);
    if (wasFinished) this.startClock(now);
    else this.advanceClock(now);
    this.version++;
    return this.position;
  }

  variation(parent: NodeIndex, decision: Decision): NodeIndex {
    return this.game.branch(parent, decision);
  }

  invalidate(expected: number): void {
    this.check(expected);
    this.version++;
  }

  synchronize(saved: MatchSnapshot): boolean {
    if (saved.version !== 1 || saved.title !== this.title || !Array.isArray(saved.tree?.nodes)) return false;
    if (gameConfigKey(saved.config) !== this.definitionKey) return false;
    return this.synchronizeAfter(saved, 0, saved.tree.nodes);
  }

  synchronizeAfter(saved: Omit<MatchHeader, "title" | "config">, start: NodeIndex, nodes: readonly RecordedNode[]): boolean {
    if (saved.version !== 1) return false;
    const nextRevision = revision(saved.revision);
    if (nextRevision < this.revision) return true;
    const origin = lineage(saved.lineage, this.origin);
    validateVersions(this.game, saved);
    if (!Array.isArray(nodes) || !Number.isSafeInteger(saved.head) || saved.head < 0 || saved.head > start + nodes.length) return false;
    let clock: ClockSnapshot | undefined;
    if (!this.game.synchronizeAfter(start, nodes, () => {
      clock = saved.clock === undefined ? undefined : this.validClock(saved.clock, saved.head);
    })) return false;
    this.timing = clock;
    this.origin = origin;
    this.position = saved.head;
    this.version = nextRevision;
    return true;
  }

  header(): MatchHeader {
    return {
      ...gameRecordHeader(this.game, this.title, this.head), revision: this.revision, lineage: this.origin,
      ...(this.timing && { clock: this.timing }),
    };
  }

  snapshot(): MatchSnapshot { return { ...this.header(), tree: this.game.record() }; }
}
