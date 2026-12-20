import type { NodeIndex } from "../core/game-tree.js";
import type { Move } from "../core/move.js";
import type { MatchSession } from "./session.js";

type Turn = "human" | "ai" | "done";

export class RandomSelfPlay {
  readonly mode: "live" | "variation";
  private current: NodeIndex;

  constructor(
    private readonly session: MatchSession,
    from: NodeIndex,
    private readonly isHuman: (seat: number) => boolean = () => true,
  ) {
    if (!session.game.isDecision(from)) throw new Error("Choose a playable position for self-play.");
    // Reusing a recorded continuation can bring a review run to the live node.
    // Only a run started there may advance the match.
    this.mode = from === session.head ? "live" : "variation";
    this.current = from;
    if (this.turn() !== "human") throw new Error("Self-play requires a human seat to move.");
  }

  get node(): NodeIndex { return this.current; }

  private turn(): Turn {
    const actor = this.session.game.actor(this.current);
    return actor === null ? "done" : this.isHuman(actor) ? "human" : "ai";
  }

  private play(move: Move): Turn {
    const { session } = this;
    this.current = this.mode === "live"
      ? session.submit(session.revision, move).node
      : session.variation(this.current, move);
    return this.turn();
  }

  /** The assigned engine supplies its own move, on the same branch as the random turns. */
  acceptAI(move: Move): Turn {
    if (this.turn() !== "ai") throw new Error("No AI move is expected.");
    return this.play(move);
  }

  /** Finish each decision (including forced moves and chance) before yielding to the host. */
  advance(budgetMs = 8): Turn {
    const deadline = performance.now() + budgetMs;
    let turn = this.turn();
    while (turn === "human") {
      const move = this.session.game.randomMove(this.current);
      if (!move) return "done";
      turn = this.play(move);
      if (performance.now() >= deadline) break;
    }
    return turn;
  }
}
