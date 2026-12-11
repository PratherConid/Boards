import { millisecondsLeft } from "../match/clock.js";
import type { MatchAccess } from "./match-access.js";

function clockText(milliseconds: number): string {
  const seconds = Math.ceil(milliseconds / 1000);
  const minutes = Math.floor(seconds / 60);
  const remainder = String(seconds % 60).padStart(2, "0");
  return minutes < 60 ? `${minutes}:${remainder}`
    : `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}:${remainder}`;
}

export function updateClocks(match: MatchAccess, holder: HTMLElement): void {
  const { clock } = match.session;
  if (!clock) return;
  const now = match.clockTime();
  for (const item of holder.querySelectorAll<HTMLElement>("[data-clock-seat]")) {
    const seat = Number(item.dataset.clockSeat);
    const remaining = millisecondsLeft(clock, seat, now);
    const text = clockText(remaining);
    if (item.textContent !== text) {
      item.textContent = text;
      item.setAttribute("aria-label", `${text} remaining`);
    }
    item.classList.toggle("low", clock.running?.seat === seat && remaining <= 10_000);
  }
}
