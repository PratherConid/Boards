import { indexOfId, type Id64 } from "./id.js";
import { freezeRecord, recordKey } from "./record.js";
import { sampleOutcome, uniformIndex, type RandomIndex } from "./chance.js";
import { selectByLabel } from "./commands.js";
import { inactiveActions, type ActionId, type ActionIndex, type Move, type MoveChoice } from "./move.js";
import { terminationKinds, type GameResult, type ModelTarget, type PositionStatus, type PositionSummary, type PositionView, type RuleEvent, type RulePosition, type Rules } from "./rules.js";

export type NodeId = Id64;
export type NodeIndex = number;

export type RecordEvent = RuleEvent | { readonly kind: "recorded-result"; readonly result: GameResult };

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

export class GameTree<Position extends RulePosition, Definition = unknown> {
  private readonly nodes: Node<Position>[];
  readonly info;

  constructor(private readonly rules: Rules<Position, Definition>, record?: TreeRecord, private readonly random: RandomIndex = uniformIndex) {
    const { id, version, title, board, seats, colors, markers, metadata, settings, samplers, evaluators, searchControl, allowAgreedDraw } = rules;
    this.info = { id, version, title, board, seats, colors, markers, metadata, settings, samplers, evaluators, searchControl, allowAgreedDraw } as const;
    this.nodes = [{ position: rules.initial, parent: null, children: [], label: "Start" }];
    if (record) {
      this.atomic(() => {
        for (const { parent, event } of record.nodes) this.restore(indexOfId(parent), event);
      });
    }
  }

  get config(): Definition { return this.rules.resolved; }

  matchModels(id: string, targets: readonly ModelTarget[]) {
    return this.rules.matchModels(id, targets);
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

  summary(id: NodeIndex): PositionSummary {
    const { ply, resigned } = this.at(id).position;
    const status = this.status(id);
    return {
      ply, resigned, actor: "actor" in status ? status.actor : null,
      result: status.kind === "terminal" ? status.result : null,
    };
  }

  view(id: NodeIndex): PositionView {
    const node = this.at(id);
    if (!node.view) {
      const board = this.rules.view(node.position);
      node.view = { ...board, ...this.summary(id),
        ...(node.event?.kind === "recorded-result" && { scores: undefined }) };
    }
    return node.view;
  }

  preview(id: NodeIndex, selections: readonly ActionId[]) {
    return this.rules.preview?.(this.at(id).position, selections);
  }

  status(id: NodeIndex): PositionStatus {
    const { position, event } = this.at(id);
    return event?.kind === "recorded-result" ? { kind: "terminal", result: event.result } : position.status;
  }

  actor(id: NodeIndex): number | null {
    return this.summary(id).actor;
  }

  isDecision(id: NodeIndex): boolean {
    return this.status(id).kind === "decision";
  }

  randomMove(id: NodeIndex): Move | null {
    return this.isDecision(id) ? this.rules.randomMove(this.at(id).position, this.random(2 ** 32)) : null;
  }

  actions(id: NodeIndex, selections: readonly ActionId[] = []) {
    const { position } = this.at(id);
    return !this.isDecision(id)
      ? inactiveActions(this.finishId())
      : this.rules.input(position).inspect(selections);
  }

  private decision(id: NodeIndex, input: Move | readonly ActionId[]) {
    const { position } = this.at(id);
    const status = this.status(id);
    if (status.kind === "terminal") throw new Error("This game has ended.");
    if (status.kind !== "decision") throw new Error("That turn is resolved automatically.");
    const moves = this.rules.input(position);
    const choice = "fields" in input ? moves.validate(input) : moves.decode(input);
    return { actor: status.actor, choice };
  }

  /** Resolve either input format without adding a branch or drawing an outcome. */
  validate(id: NodeIndex, input: Move | readonly ActionId[]): MoveChoice {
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
    return this.atomic(() => this.settle(recorded ?? this.restore(parent, { kind: "move", actor, move: choice.move })));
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
    const { position, event: previous } = this.at(parent);
    if (previous?.kind === "recorded-result") throw new Error("This game has ended.");
    if (event.kind !== "recorded-result") {
      const next = this.rules.apply(position, event);
      return this.append(parent, next.position, next.label, next.event);
    }

    // Imported scores are a tree annotation. They can supersede the rules'
    // terminal score without advancing or changing the underlying position.
    const { kind, winners, reason, margin } = event.result ?? {};
    if (!terminationKinds.includes(kind) || (margin !== undefined && (!Number.isFinite(margin) || margin < 0))
      || !Array.isArray(winners) || new Set(winners).size !== winners.length
      || winners.some(seat => !Number.isInteger(seat) || seat < 0 || seat >= this.rules.seats.length)
      || typeof reason !== "string" || !reason.trim() || reason.length > 120
      || position.status.kind === "chance" || position.status.kind === "forced") {
      throw new Error("Invalid recorded game result.");
    }
    const result = { kind, winners: [...winners], reason, ...(margin !== undefined && { margin }) };
    return this.append(parent, position, reason, freezeRecord({ kind: "recorded-result", result } as const));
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
      const status = this.status(head);
      switch (status.kind) {
        case "decision":
        case "terminal":
          return head;
        case "chance": {
          // Always sample from the full distribution. Several draws may follow one move.
          const { id: outcome } = sampleOutcome(status.outcomes, this.random);
          const recorded = this.at(head).children.find(id => {
            const event = this.at(id).event;
            return event?.kind === "chance" && event.outcome === outcome;
          });
          head = recorded ?? this.restore(head, { kind: "chance", outcome });
          break;
        }
        case "forced": {
          const { actor, choice: { move } } = status;
          head = this.recordedMove(head, move, true) ?? this.restore(head, { kind: "move", actor, move, automatic: true });
          break;
        }
      }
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
