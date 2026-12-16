import type { NodeIndex } from "../core/game-tree.js";
import type { MatchSession } from "./session.js";

export class RandomSelfPlay {
  private readonly live: boolean;
  private current: NodeIndex;

  constructor(
    private readonly session: MatchSession,
    from: NodeIndex,
    private readonly isHuman: (seat: number) => boolean = () => true,
  ) {
    if (!session.game.isDecision(from)) throw new Error("Choose a playable position for self-play.");
    // Reusing a recorded continuation can bring a review run to the live node.
    // Only a run started there may advance the match.
    this.live = from === session.head;
    this.current = from;
    if (!this.humanTurn()) throw new Error("Self-play requires a human seat to move.");
  }

  get node(): NodeIndex { return this.current; }

  private humanTurn(): boolean {
    const actor = this.session.game.actor(this.current);
    return actor !== null && this.isHuman(actor);
  }

  /** Finish each decision (including forced moves and chance) before yielding to the host. */
  advance(budgetMs = 8): boolean {
    const { session } = this;
    const deadline = performance.now() + budgetMs;
    while (this.humanTurn()) {
      const move = session.game.randomMove(this.current);
      if (!move) return false;
      this.current = this.live
        ? session.submit(session.revision, move)
        : session.variation(this.current, move);
      if (performance.now() >= deadline) return this.humanTurn();
    }
    return false;
  }
}
