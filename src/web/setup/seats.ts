import type { EngineSettings, SeatEngines } from "../../ai/protocol.js";
import type { OpenGame } from "../../games/catalog.js";
import type { SeatPlan } from "../../match/protocol.js";
import { engineFields } from "../engine-fields.js";
import { element, label } from "../dom.js";

function seatRow(id: string, index: number, info: OpenGame["info"], online: boolean, initial?: EngineSettings | null) {
  const row = label("div", "", "seat-row");
  const caption = label("label", "");
  const choice = document.createElement("select");
  choice.id = caption.htmlFor = id + "-seat-" + index;
  if (online) choice.append(new Option("Me", "host"), new Option("Open", "open"), new Option("Invite", "invite"));
  else choice.append(new Option("Human", "host"));
  choice.append(new Option("AI", "ai"));
  choice.value = initial ? "ai" : online && index ? "open" : "host";
  const engine = engineFields(info, choice.id, online, initial ?? undefined);
  const name = document.createElement("input");
  name.id = id + "-invite-" + index;
  name.autocomplete = "off";
  name.autocapitalize = "off";
  name.spellcheck = false;
  name.placeholder = "Username";
  name.required = true;
  name.maxLength = 24;
  name.minLength = 3;
  const update = () => {
    name.hidden = name.disabled = choice.value !== "invite";
    engine.show(choice.value === "ai");
  };
  choice.addEventListener("change", update);
  update();
  row.append(caption, choice, name, engine.fields);
  return {
    row,
    describe(title: string) {
      caption.textContent = title;
      name.setAttribute("aria-label", "Invite to " + title);
    },
    read(): SeatPlan {
      if (choice.value === "ai") return { engine: engine.read() };
      if (choice.value === "invite") return { invite: name.value.trim() };
      return choice.value === "host" ? "host" : "open";
    },
  };
}

export class Seats {
  private readonly container: HTMLElement;

  constructor(private readonly id: string) { this.container = element(id + "-seats"); }
  private rows: ReturnType<typeof seatRow>[] = [];
  private online = false;

  reset(): void {
    this.rows = [];
    this.container.replaceChildren();
  }

  render(info: OpenGame["info"], online: boolean, random: boolean, initial?: SeatEngines): void {
    if (this.online !== online) this.reset();
    this.online = online;
    const { seats } = info;
    for (const removed of this.rows.splice(seats.length)) removed.row.remove();
    seats.forEach((title, index) => {
      let item = this.rows[index];
      if (!item) {
        item = seatRow(this.id, index, info, online, initial?.[index]);
        this.rows.push(item);
        this.container.append(item.row);
      }
      item.describe(online && random ? "Player " + (index + 1) : title);
    });
  }

  read(): SeatPlan[] { return this.rows.map(item => item.read()); }

  local() {
    return this.read().map(item => typeof item === "object" && "engine" in item ? item.engine : null);
  }
}
