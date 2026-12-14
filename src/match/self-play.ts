import type { NodeIndex } from "../core/game-tree.js";
import type { MatchSession } from "./session.js";

export class RandomSelfPlay {
  private readonly live: boolean;
  private current: NodeIndex;

  constructor(private readonly session: MatchSession, from: NodeIndex) {
    if (!session.game.isDecision(from)) throw new Error("Choose a playable position for self-play.");
    // Reusing a recorded continuation can bring a review run to the live node.
    // Only a run started there may advance the match.
    this.live = from === session.head;
    this.current = from;
  }

  get node(): NodeIndex { return this.current; }

  /** Finish each decision (including forced moves and chance) before yielding to the host. */
  advance(budgetMs = 8): boolean {
    const { session } = this;
    const deadline = performance.now() + budgetMs;
    do {
      const move = session.game.randomMove(this.current);
      if (!move) return false;
      this.current = this.live
        ? session.submit(session.revision, move)
        : session.variation(this.current, move);
    } while (performance.now() < deadline);
    return session.game.isDecision(this.current);
  }
}
