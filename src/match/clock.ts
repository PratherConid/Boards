export interface TimeControl {
  readonly initialMs: number;
  readonly incrementMs: number;
}

export interface ClockSnapshot extends TimeControl {
  readonly remainingMs: readonly number[];
  readonly running: { readonly seat: number; readonly since: number } | null;
}

const maxDuration = Math.floor(Number.MAX_SAFE_INTEGER / 2);
const duration = (value: number) => Number.isSafeInteger(value) && value >= 0 && value <= maxDuration;

export function initialClock(settings: TimeControl, seats: number): ClockSnapshot {
  if (!duration(settings.initialMs) || settings.initialMs === 0 || !duration(settings.incrementMs)) {
    throw new Error("Set a positive initial time and a nonnegative increment in whole milliseconds.");
  }
  const { initialMs, incrementMs } = settings;
  return { initialMs, incrementMs, remainingMs: Array<number>(seats).fill(initialMs), running: null };
}

export function readClock(clock: ClockSnapshot, seats: number): ClockSnapshot {
  const settings = initialClock(clock, seats);
  if (!Array.isArray(clock.remainingMs) || clock.remainingMs.length !== seats || !clock.remainingMs.every(duration)) {
    throw new Error("The saved clock needs a remaining time for each seat.");
  }
  const running = clock.running;
  if (running !== null && (!running || !Number.isInteger(running.seat) || running.seat < 0 || running.seat >= seats
      || !Number.isSafeInteger(running.since) || running.since < 0 || running.since > maxDuration)) {
    throw new Error("The saved clock has an invalid running seat or timestamp.");
  }
  return { ...settings, remainingMs: [...clock.remainingMs], running: running && { ...running } };
}

export function millisecondsLeft(clock: ClockSnapshot, seat: number, now: number): number {
  const since = clock.running?.seat === seat ? clock.running.since : now;
  return Math.max(0, clock.remainingMs[seat] - Math.max(0, now - since));
}

export function switchClock(clock: ClockSnapshot, next: number | null, now: number, increment?: number): ClockSnapshot {
  const remainingMs = clock.remainingMs.map((_, seat) =>
    Math.min(maxDuration, millisecondsLeft(clock, seat, now) + (increment === seat ? clock.incrementMs : 0)));
  return { ...clock, remainingMs, running: next === null ? null : { seat: next, since: now } };
}

export function clockDeadline(clock: ClockSnapshot | undefined): number | null {
  return clock?.running ? clock.running.since + clock.remainingMs[clock.running.seat] : null;
}
