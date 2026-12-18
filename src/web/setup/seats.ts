import type { EngineChoice } from "../../ai/types.js";
import type { EngineGame } from "../../ai/options.js";
import type { SeatPlan } from "../../match/protocol.js";
import { onBrowserModelsChanged } from "../browser-models.js";
import type { LocalEngines } from "../match-access.js";
import { engineFields } from "../engine-fields.js";
import { element, label } from "../dom.js";

function seatRow(id: string, index: number, game: EngineGame, online: boolean, initial?: EngineChoice | null) {
  const row = label("div", "", "seat-row");
  const caption = label("label", "");
  const choice = document.createElement("select");
  choice.id = caption.htmlFor = id + "-seat-" + index;
  if (online) choice.append(new Option("Me", "host"), new Option("Open", "open"), new Option("Invite", "invite"));
  else choice.append(new Option("Human", "host"));
  choice.append(new Option("AI", "ai"));
  choice.value = initial ? "ai" : online && index ? "open" : "host";
  const engine = engineFields(choice.id, game, online, initial ?? undefined);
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
    row, refreshBrowserModels: engine.refreshBrowserModels, setGame: engine.setGame,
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
  private rows: ReturnType<typeof seatRow>[] = [];
  private online = false;
  private game?: EngineGame["game"];

  constructor(private readonly id: string) {
    this.container = element(id + "-seats");
    onBrowserModelsChanged(() => {
      for (const row of this.rows) row.refreshBrowserModels();
    });
  }

  reset(): void {
    this.rows = [];
    this.game = undefined;
    this.container.replaceChildren();
  }

  render(definition: EngineGame, server?: { random: boolean }, initial?: LocalEngines): void {
    const { info } = definition.game;
    if (this.online !== Boolean(server) || this.game?.info.id !== info.id) this.reset();
    if (this.game !== definition.game) {
      this.game = definition.game;
      for (const row of this.rows) row.setGame(definition);
    }
    this.online = Boolean(server);
    const { seats } = info;
    for (const removed of this.rows.splice(seats.length)) removed.row.remove();
    seats.forEach((title, index) => {
      let item = this.rows[index];
      if (!item) {
        item = seatRow(this.id, index, definition, this.online, initial?.[index]);
        this.rows.push(item);
        this.container.append(item.row);
      }
      item.describe(server?.random ? "Player " + (index + 1) : title);
    });
  }

  read(): SeatPlan[] { return this.rows.map(item => item.read()); }

  local(): LocalEngines { return this.rows.map(item => item.local()); }
}
