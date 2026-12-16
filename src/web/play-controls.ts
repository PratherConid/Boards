import type { MatchAccess } from "./match-access.js";

/** Match permissions are authoritative. These restrictions also account for the player's current view. */
export function playControls(match: MatchAccess, node: number, blocked: boolean) {
  const { game, head } = match.session;
  const live = node === head;
  const ready = !blocked && live;
  const drawAvailable = !match.online && !!game.info.allowAgreedDraw;
  return {
    canResign: ready && match.resignableSeats.length > 0,
    drawAvailable,
    canDraw: drawAvailable && ready && game.isDecision(node),
    rewindTarget: match.online && !blocked ? match.rewindTarget(node) : null,
    canCopy: (!live || match.online) && game.isDecision(node),
  };
}

export function canDecide(match: MatchAccess, node: number, blocked: boolean): boolean {
  if (blocked || !match.session.game.isDecision(node)) return false;
  if (node !== match.session.head) return match.canVary();
  return match.canPlay(match.session.game.actor(node)!);
}
