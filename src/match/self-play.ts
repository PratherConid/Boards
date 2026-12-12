import type { MatchSession } from "./session.js";

/** Finish each decision (including forced moves and chance) before yielding to the host. */
export function playRandomBatch(session: MatchSession, budgetMs = 8): boolean {
  const deadline = performance.now() + budgetMs;
  do {
    const move = session.game.randomMove(session.head);
    if (!move) return false;
    session.submit(session.revision, move);
  } while (performance.now() < deadline);
  return session.game.isDecision(session.head);
}
