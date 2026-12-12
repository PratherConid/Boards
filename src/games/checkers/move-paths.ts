import { captureStep, finishedBoard, jumps, quietMoves, type CaptureStyle, type CheckerSide, type Jump, type Trail } from "./movement.js";

interface PathView {
  readonly squares: readonly number[];
  readonly next: readonly number[];
  readonly captureTargets?: ReadonlySet<number>;
  readonly complete: boolean;
}

function capturePaths(initial: Trail, style: CaptureStyle) {
  const lengths = new Map<string, number>();
  const longest = (trail: Trail): number => {
    const key = `${trail.at}/${trail.held}`;
    const cached = lengths.get(key);
    if (cached !== undefined) return cached;
    let result = 0;
    for (const jump of jumps(trail, style)) result = Math.max(result, 1 + longest(captureStep(trail, jump, style)));
    lengths.set(key, result);
    return result;
  };
  const next = (trail: Trail): Jump[] => {
    const available = jumps(trail, style);
    if (!style.international) return available;
    const best = longest(trail);
    return available.filter(jump => 1 + longest(captureStep(trail, jump, style)) === best);
  };
  return {
    length: style.international ? longest(initial) : 1,
    follow(destinations: readonly number[]): PathView | undefined {
      let current = initial;
      for (const to of destinations) {
        const jump = next(current).find(candidate => candidate.to === to);
        if (!jump) return undefined;
        current = captureStep(current, jump, style);
      }
      const options = next(current);
      const complete = destinations.length > 0 && !options.length;
      return {
        squares: complete ? finishedBoard(current, style) : current.squares,
        next: options.map(jump => jump.to),
        captureTargets: new Set(options.map(jump => jump.captured)),
        complete,
      };
    },
  };
}

export function movePaths(squares: readonly number[], side: CheckerSide, style: CaptureStyle) {
  const quiet = new Map<number, readonly number[]>();
  const plans = new Map<number, ReturnType<typeof capturePaths>>();
  let longest = 0;
  for (const [at, piece] of squares.entries()) {
    if (piece * side <= 0) continue;
    const initial = { squares, at, held: 0n };
    if (jumps(initial, style).length) {
      const capture = capturePaths(initial, style);
      longest = Math.max(longest, capture.length);
      plans.set(at, capture);
    } else {
      const moves = quietMoves(squares, at, style);
      if (moves.length) quiet.set(at, moves);
    }
  }
  const capture = plans.size > 0;
  const choices = capture ? [...plans].flatMap(([at, plan]) => plan.length === longest ? [at] : []) : [...quiet.keys()];
  return {
    choices,
    capture,
    follow(path: readonly number[]): PathView | undefined {
      const [source, ...destinations] = path;
      if (!choices.includes(source) || path.length > squares.length / 2 + 1) return undefined;
      if (capture) return plans.get(source)!.follow(destinations);
      const next = quiet.get(source)!;
      if (!destinations.length) return { squares, next, complete: false };
      if (destinations.length !== 1 || !next.includes(destinations[0])) return undefined;
      const to = destinations[0];
      const moved = [...squares];
      moved[to] = moved[source];
      moved[source] = 0;
      return { squares: finishedBoard({ squares: moved, at: to, held: 0n }, style), next: [], complete: true };
    },
  };
}
