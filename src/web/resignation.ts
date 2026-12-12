import { element } from "./dom.js";
import type { MatchAccess } from "./match-access.js";

export async function chooseResignation(match: MatchAccess): Promise<number | undefined> {
  const seats = match.resignableSeats;
  if (!seats.length) return undefined;
  const names = match.session.game.info.seats;
  if (seats.length === 1) {
    const message = match.online ? `Resign as ${names[seats[0]]}?` : "Resign this game?";
    return window.confirm(message) ? seats[0] : undefined;
  }
  const dialog = element<HTMLDialogElement>("resign-dialog");
  const select = element<HTMLSelectElement>("resign-seat");
  select.replaceChildren(...seats.map(seat => new Option(`${seat + 1} · ${names[seat]}`, String(seat))));
  dialog.returnValue = "";
  return new Promise(resolve => {
    dialog.addEventListener("close", () => {
      resolve(dialog.returnValue === "resign" ? Number(select.value) : undefined);
    }, { once: true });
    dialog.showModal();
  });
}
