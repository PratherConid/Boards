import { indexOfId, type Id64 } from "./id.js";
import { recordKey } from "./record-key.js";
import { sampleOutcome, uniformIndex, type RandomIndex } from "./chance.js";
import { selectByLabel } from "./commands.js";
import { inactiveActions, type ActionId, type ActionIndex, type Move, type MoveChoice } from "./move.js";
import { terminationKinds, type GameResult, type PositionView, type Rules } from "./rules.js";

export type NodeId = Id64;
export type NodeIndex = number;

export type RecordEvent =
  | { readonly kind: "move"; readonly actor: number; readonly move: Move; readonly automatic?: boolean }
  | { readonly kind: "resign"; readonly actor: number }
  | { readonly kind: "timeout"; readonly actor: number }
  | { readonly kind: "draw" }
  | { readonly kind: "recorded-result"; readonly result: GameResult }
  | { readonly kind: "chance"; readonly outcome: string };

export interface RecordedNode {
  readonly parent: NodeId;
  readonly event: RecordEvent;
}

export interface TreeRecord {
  readonly nodes: readonly RecordedNode[];
}

interface Node<Position> {
  readonly position: Position;
  readonly parent: NodeIndex | null;
  readonly children: NodeIndex[];
  readonly label: string;
  readonly event?: RecordEvent;
  view?: PositionView;
}

export class GameTree<Position, Choice extends MoveChoice = MoveChoice> {
  private readonly nodes: Node<Position>[];

  constructor(private readonly rules: Rules<Position, Choice>, record?: TreeRecord, private readonly random: RandomIndex = uniformIndex) {
    this.nodes = [{ position: rules.initial(), parent: null, children: [], label: "Start" }];
    if (record) {
      this.atomic(() => {
        for (const { parent, event } of record.nodes) this.restore(indexOfId(parent), event);
      });
    }
  }

  get info() {
    const { id, version, title, board, seats, colors, markers, settings, samplers, evaluators, agreeDraw } = this.rules;
    return { id, version, title, board, seats, colors, markers, settings, samplers, evaluators, allowAgreedDraw: Boolean(agreeDraw) };
  }

  private at(id: NodeIndex): Node<Position> {
    const found = Number.isSafeInteger(id) && id >= 0 ? this.nodes[id] : undefined;
    if (!found) throw new Error("Unknown game position.");
    return found;
  }

  describe(id: NodeIndex) {
    const { parent, children, label, event } = this.at(id);
    const move = event?.kind === "move" ? event.move : undefined;
    return { id, parent, children: [...children], label, move, actor: event && "actor" in event ? event.actor : null };
  }

  history() {
    return this.nodes.map((_, id) => this.describe(id));
  }

  get size(): number { return this.nodes.length; }

  isAncestor(ancestor: NodeIndex, descendant: NodeIndex): boolean {
    if (ancestor >= descendant) return false;
    for (let parent = this.at(descendant).parent; parent !== null; parent = this.at(parent).parent) {
      if (parent === ancestor) return true;
    }
    return false;
  }

  view(id: NodeIndex): PositionView {
    const node = this.at(id);
    if (node.view) return node.view;
    const { position, event } = node;
    const view = this.rules.view(position);
    if (event?.kind === "recorded-result") {
      return node.view = { ...view, actor: null, result: event.result, scores: undefined };
    }
    return node.view = view;
  }

  preview(id: NodeIndex, selections: readonly ActionId[]) {
    return this.rules.preview?.(this.at(id).position, selections);
  }

  private automatic(position: Position): boolean {
    return Boolean(this.rules.forcedMove?.(position) || this.rules.chance?.outcomes(position).length);
  }

  actor(id: NodeIndex): number | null {
    const node = this.at(id);
    if (node.event?.kind === "recorded-result") return null;
    return node.view ? node.view.actor : this.rules.actor(node.position);
  }

  isDecision(id: NodeIndex): boolean {
    return this.actor(id) !== null && !this.automatic(this.at(id).position);
  }

  randomMove(id: NodeIndex): Move | null {
    const { position, event } = this.at(id);
    if (event?.kind === "recorded-result") return null;
    return this.rules.randomMove(position, this.random(2 ** 32));
  }

  actions(id: NodeIndex, selections: readonly ActionId[] = []) {
    const { position } = this.at(id);
    return !this.isDecision(id)
      ? inactiveActions(this.finishId())
      : this.rules.input.inspect(position, selections);
  }

  private decision(id: NodeIndex, input: Move | readonly ActionId[]) {
    const { position } = this.at(id);
    const actor = this.actor(id);
    if (actor === null) throw new Error("This game has ended.");
    if (this.automatic(position)) throw new Error("That turn is resolved automatically.");
    const choice = "fields" in input
      ? this.rules.input.validate(position, input)
      : this.rules.input.decode(position, input);
    return { actor, choice };
  }

  /** Resolve either input format without adding a branch or drawing an outcome. */
  validate(id: NodeIndex, input: Move | readonly ActionId[]): Choice {
    return this.decision(id, input).choice;
  }

  encode(id: NodeIndex, move: Move): ActionIndex[] {
    const choice = this.validate(id, move);
    return [...choice.selections, this.finishId()];
  }

  readNotation(id: NodeIndex, text: string): Move {
    if (!this.isDecision(id) || !this.rules.readNotation) throw new Error("Game notation is unavailable here.");
    return this.rules.readNotation(this.at(id).position, text);
  }

  selectLabels(id: NodeIndex, prefix: readonly ActionIndex[], targets: readonly string[]): ActionIndex[] {
    const next = [...prefix];
    for (const target of targets) {
      try {
        next.push(selectByLabel(this.rules.board.vertices, this.actions(id, next), target));
      } catch (error) {
        if (prefix.length || targets.length !== 1 || !this.rules.readNotation) throw error;
        return this.encode(id, this.readNotation(id, target)).slice(0, -1);
      }
    }
    return next;
  }

  recordResult(parent: NodeIndex, result: GameResult): NodeIndex {
    return this.restore(parent, { kind: "recorded-result", result });
  }

  private finishId(): ActionIndex {
    return this.rules.board.vertices.length + this.rules.palette.length;
  }

  /** Importers can preserve repeated lines as separate siblings. Play shares matching events. */
  branch(parent: NodeIndex, decision: Move | readonly ActionId[], { reuseContinuation = true } = {}): NodeIndex {
    const { actor, choice } = this.decision(parent, decision);
    const recorded = reuseContinuation ? this.recordedMove(parent, choice.move) : undefined;
    return this.atomic(() => this.settle(recorded ?? this.play(parent, actor, choice)));
  }

  private recordedMove(parent: NodeIndex, move: Move, automatic = false): NodeIndex | undefined {
    const children = this.at(parent).children;
    if (!children.length) return undefined;
    const key = recordKey(move);
    return children.find(id => {
      const event = this.at(id).event;
      return event?.kind === "move" && Boolean(event.automatic) === automatic && recordKey(event.move) === key;
    });
  }

  resign(parent: NodeIndex, actor: number): NodeIndex {
    return this.atomic(() => this.settle(this.restore(parent, { kind: "resign", actor })));
  }

  timeout(parent: NodeIndex, actor: number): NodeIndex {
    return this.atomic(() => this.settle(this.restore(parent, { kind: "timeout", actor })));
  }

  settlePending(parent: NodeIndex): NodeIndex {
    return this.atomic(() => this.settle(parent));
  }

  agreeDraw(parent: NodeIndex): NodeIndex {
    return this.restore(parent, { kind: "draw" });
  }

  /** Walk only this branch, skipping automatic moves and non-move events. */
  beforeLastMove(from: NodeIndex, seats: readonly number[]): NodeIndex | null {
    for (let node = this.at(from); node.parent !== null; node = this.at(node.parent)) {
      const { event } = node;
      if (event?.kind === "move" && !event.automatic && seats.includes(event.actor)) return node.parent;
    }
    return null;
  }

  canRewind(from: NodeIndex, target: NodeIndex): boolean {
    return this.isAncestor(target, from) && this.isDecision(target);
  }

  rewind(from: NodeIndex, target: NodeIndex): NodeIndex {
    if (!this.canRewind(from, target)) throw new Error("Rewind to an earlier playable position on the live line.");
    const previous = this.at(from).position;
    const restored = this.at(target).position;
    return this.atomic(() => {
      let head = target;
      for (const actor of this.rules.retainedResignations?.(previous, restored) ?? []) {
        head = this.restore(head, { kind: "resign", actor });
      }
      return this.settle(head);
    });
  }

  private atomic<T>(action: () => T): T {
    const size = this.nodes.length;
    const checkpoint = this.rules.checkpoint();
    try { return action(); }
    catch (error) {
      this.rules.rollback(checkpoint);
      while (this.nodes.length > size) {
        const added = this.nodes.pop()!;
        this.at(added.parent!).children.pop();
      }
      throw error;
    }
  }

  private restore(parent: NodeIndex, event: RecordEvent): NodeIndex {
    const node = this.at(parent);
    const position = node.position;
    let next: Position;
    let label: string;
    if (node.event?.kind === "recorded-result") throw new Error("This game has ended.");
    if (event.kind === "chance") {
      const chance = this.rules.chance;
      const outcomeId = event.outcome;
      const outcome = chance?.outcomes(position).find(outcome => outcome.id === outcomeId);
      if (!chance || !outcome) throw new Error("Unknown chance outcome.");
      next = chance.resolve(position, outcome.id);
      label = outcome.label;
    } else if (event.kind === "resign") {
      if (this.rules.chance?.outcomes(position).length) throw new Error("Settle the chance outcome before resigning.");
      next = this.rules.resign(position, event.actor);
      label = `${this.rules.seats[event.actor]} resigned`;
    } else if (event.kind === "timeout") {
      if (!Number.isInteger(event.actor) || this.rules.actor(position) !== event.actor) {
        throw new Error("Only the running seat can time out.");
      }
      next = this.rules.timeout(position, event.actor);
      label = `${this.rules.seats[event.actor]} ran out of time`;
    } else if (event.kind === "recorded-result") {
      const result = event.result;
      const { kind, winners, reason, margin } = result ?? {};
      if (!terminationKinds.includes(kind) || (margin !== undefined && (!Number.isFinite(margin) || margin < 0))
        || !Array.isArray(winners) || new Set(winners).size !== winners.length
        || winners.some(seat => !Number.isInteger(seat) || seat < 0 || seat >= this.rules.seats.length)
        || typeof reason !== "string" || !reason.trim() || reason.length > 120 || this.automatic(position)) {
        throw new Error("Invalid recorded game result.");
      }
      next = position;
      label = reason;
      event = { kind: "recorded-result", result: { kind, winners: [...winners], reason, ...(margin !== undefined && { margin }) } };
    } else if (event.kind === "draw") {
      if (!this.rules.agreeDraw || this.rules.actor(position) === null) throw new Error("A draw by agreement is unavailable.");
      next = this.rules.agreeDraw(position);
      label = "Draw by agreement";
    } else if (event.kind === "move") {
      if (this.rules.actor(position) !== event.actor) throw new Error("It is another player's turn.");
      const forced = this.rules.forcedMove?.(position);
      if (Boolean(forced) !== Boolean(event.automatic) || (forced && recordKey(event.move) !== recordKey(forced))) {
        throw new Error("Invalid automatic move.");
      }
      const choice = this.rules.input.validate(position, event.move);
      return this.play(parent, event.actor, choice, event.automatic);
    } else {
      throw new Error("Unknown game event.");
    }
    return this.append(parent, next, label, event);
  }

  private play(parent: NodeIndex, actor: number, choice: Choice, automatic = false): NodeIndex {
    const before = this.at(parent).position;
    const next = this.rules.play(before, choice);
    const label = automatic ? `${this.rules.seats[actor]} passes`
      : this.rules.transitionLabel?.(before, next, choice) ?? choice.label;
    const event = { kind: "move", actor, move: choice.move, ...(automatic && { automatic }) } as const;
    return this.append(parent, next, label, event);
  }

  private append(parent: NodeIndex, position: Position, label: string, event: RecordEvent): NodeIndex {
    const id = this.nodes.length;
    this.nodes.push({ parent, position, children: [], label, event });
    this.at(parent).children.push(id);
    return id;
  }

  private settle(from: NodeIndex): NodeIndex {
    let head = from;
    while (true) {
      const { position, children } = this.at(head);
      const chance = this.rules.chance;
      const outcomes = chance?.outcomes(position);
      if (chance && outcomes?.length) {
        // Sample from the rules on every play. Recorded children may cover only
        // some outcomes, and a single move can require several successive draws.
        const { id: outcome, label } = sampleOutcome(outcomes, this.random);
        const recorded = children.find(id => {
          const event = this.at(id).event;
          return event?.kind === "chance" && event.outcome === outcome;
        });
        head = recorded ?? this.append(head, chance.resolve(position, outcome), label, { kind: "chance", outcome });
        continue;
      }
      const move = this.rules.forcedMove?.(position);
      if (!move) return head;
      const actor = this.rules.actor(position);
      if (actor === null) return head;
      head = this.recordedMove(head, move, true) ?? this.restore(head, { kind: "move", actor, move, automatic: true });
    }
  }

  /** The ordered events on one branch, including automatic moves and chance. */
  lineTo(id: NodeIndex): RecordEvent[] {
    const line: RecordEvent[] = [];
    for (let node = this.at(id); node.parent !== null; node = this.at(node.parent)) {
      line.push(node.event!);
    }
    return line.reverse();
  }

  record(): TreeRecord {
    return { nodes: this.eventsAfter(0) };
  }

  eventsAfter(node: NodeIndex): RecordedNode[] {
    this.at(node);
    return this.nodes.slice(node + 1).map(({ parent, event }) => ({ parent: parent!, event: event! }));
  }

  synchronize(record: TreeRecord): boolean {
    return this.synchronizeAfter(0, record.nodes);
  }

  synchronizeAfter(start: NodeIndex, nodes: readonly RecordedNode[], verify?: () => void): boolean {
    const existing = this.nodes.length - 1;
    if (!Number.isSafeInteger(start) || start < 0 || start > existing || !Array.isArray(nodes)
      || start + nodes.length < existing) return false;
    const overlap = existing - start;
    for (let index = 0; index < overlap; index++) {
      const current = this.nodes[start + index + 1];
      const stored = nodes[index];
      if (stored.parent !== current.parent || recordKey(stored.event) !== recordKey(current.event)) return false;
    }
    this.atomic(() => {
      for (const { parent, event } of nodes.slice(overlap)) this.restore(indexOfId(parent), event);
      verify?.();
    });
    return true;
  }
}
