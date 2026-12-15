import type { EngineChoice } from "../../ai/protocol.js";
import type { GameConfig, OpenGame } from "../../games/catalog.js";
import type { SeatPlan } from "../../match/protocol.js";
import { checkpointPicker } from "../checkpoint-picker.js";
import type { LocalAI } from "../match-access.js";
import { engineFields } from "../engine-fields.js";
import { element, label } from "../dom.js";

function seatRow(id: string, index: number, game: string, hasModel: boolean, online: boolean, initial?: EngineChoice | null) {
  const row = label("div", "", "seat-row");
  const caption = label("label", "");
  const choice = document.createElement("select");
  choice.id = caption.htmlFor = id + "-seat-" + index;
  if (online) choice.append(new Option("Me", "host"), new Option("Open", "open"), new Option("Invite", "invite"));
  else choice.append(new Option("Human", "host"));
  choice.append(new Option("AI", "ai"));
  choice.value = initial ? "ai" : online && index ? "open" : "host";
  const engine = engineFields(choice.id, game, hasModel, online, initial ?? undefined);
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
    row, setAvailable: engine.setAvailable,
    describe(title: string) {
      caption.textContent = title;
      name.setAttribute("aria-label", "Invite to " + title);
    },
    local() { return choice.value === "ai" ? engine.read() : null; },
    read(): SeatPlan {
      if (choice.value === "ai") {
        const { host: _host, ...settings } = engine.read();
        return { engine: settings };
      }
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
  private picker?: ReturnType<typeof checkpointPicker>;
  private hasModel = false;

  reset(): void {
    this.rows = [];
    this.picker = undefined;
    this.hasModel = false;
    this.container.replaceChildren();
  }

  render(info: OpenGame["info"], server?: { random: boolean }, initial?: LocalAI): void {
    if (this.online !== Boolean(server)) this.reset();
    this.online = Boolean(server);
    if (!server && info.modelEncoder && !this.picker) this.showModel(initial?.checkpoint);
    const { seats } = info;
    for (const removed of this.rows.splice(seats.length)) removed.row.remove();
    seats.forEach((title, index) => {
      let item = this.rows[index];
      if (!item) {
        item = seatRow(this.id, index, info.id, this.hasModel, this.online, initial?.players[index]);
        this.rows.push(item);
        this.container.append(item.row);
      }
      item.describe(server?.random ? "Player " + (index + 1) : title);
    });
  }

  showModel(current?: LocalAI["checkpoint"]) {
    this.picker = checkpointPicker(this.id, current, available => {
      this.hasModel = available;
      for (const row of this.rows) row.setAvailable(available);
    });
    this.container.append(this.picker.fields);
  }

  read(): SeatPlan[] { return this.rows.map(item => item.read()); }

  async local(config: GameConfig): Promise<LocalAI> {
    const players = this.rows.map(item => item.local());
    const checkpoint = await this.picker?.read(config);
    return { players, checkpoint };
  }
}
