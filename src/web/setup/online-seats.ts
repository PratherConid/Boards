import type { SeatPlan } from "../../match/protocol.js";
import { element, label } from "../dom.js";

function seatRow(index: number) {
  const row = label("div", "", "seat-row");
  const caption = label("label", "");
  const choice = document.createElement("select");
  choice.id = caption.htmlFor = "setup-seat-" + index;
  choice.append(new Option("Me", "host"), new Option("Open", "open"), new Option("Invite", "invite"));
  choice.value = index ? "open" : "host";
  const name = document.createElement("input");
  name.id = "setup-invite-" + index;
  name.autocomplete = "off";
  name.autocapitalize = "off";
  name.spellcheck = false;
  name.placeholder = "Username";
  name.required = true;
  name.maxLength = 24;
  name.minLength = 3;
  const update = () => { name.hidden = name.disabled = choice.value !== "invite"; };
  choice.addEventListener("change", update);
  update();
  row.append(caption, choice, name);
  return {
    row,
    describe(title: string) {
      caption.textContent = title;
      name.setAttribute("aria-label", "Invite to " + title);
    },
    read(): SeatPlan {
      if (choice.value === "invite") return { invite: name.value.trim() };
      return choice.value === "host" ? "host" : "open";
    },
  };
}

export class OnlineSeats {
  private readonly container = element("setup-seats");
  private rows: ReturnType<typeof seatRow>[] = [];

  reset(): void {
    this.rows = [];
    this.container.replaceChildren();
  }

  render(seats: readonly string[], random: boolean): void {
    for (const removed of this.rows.splice(seats.length)) removed.row.remove();
    seats.forEach((title, index) => {
      let item = this.rows[index];
      if (!item) {
        item = seatRow(index);
        this.rows.push(item);
        this.container.append(item.row);
      }
      item.describe(random ? "Player " + (index + 1) : title);
    });
  }

  read(): SeatPlan[] { return this.rows.map(item => item.read()); }
}
