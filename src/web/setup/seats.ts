import type { Checkpoint } from "../../ai/evaluators.js";
import type { EngineChoice } from "../../ai/protocol.js";
import type { OpenGame } from "../../games/catalog.js";
import type { SeatPlan } from "../../match/protocol.js";
import { checkpointPicker } from "../checkpoint-picker.js";
import type { LocalAI } from "../match-access.js";
import { engineFields } from "../engine-fields.js";
import { element, label } from "../dom.js";

function seatRow(id: string, index: number, game: OpenGame["info"], files: readonly Checkpoint[], online: boolean, initial?: EngineChoice | null) {
  const row = label("div", "", "seat-row");
  const caption = label("label", "");
  const choice = document.createElement("select");
  choice.id = caption.htmlFor = id + "-seat-" + index;
  if (online) choice.append(new Option("Me", "host"), new Option("Open", "open"), new Option("Invite", "invite"));
  else choice.append(new Option("Human", "host"));
  choice.append(new Option("AI", "ai"));
  choice.value = initial ? "ai" : online && index ? "open" : "host";
  const engine = engineFields(choice.id, game, files, online, initial ?? undefined);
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
    row, setFiles: engine.setFiles, setGame: engine.setGame,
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
  private files: readonly Checkpoint[] = [];
  private game?: string;
  private registry?: string;

  reset(): void {
    this.rows = [];
    this.picker = undefined;
    this.files = [];
    this.game = this.registry = undefined;
    this.container.replaceChildren();
  }

  render(info: OpenGame["info"], server?: { random: boolean }, initial?: LocalAI): void {
    const registry = JSON.stringify([info.id, info.evaluators]);
    if (this.online !== Boolean(server) || this.game !== info.id) this.reset();
    this.game = info.id;
    if (this.registry !== registry) {
      this.registry = registry;
      this.picker?.setGame(info);
      for (const row of this.rows) row.setGame(info);
    }
    this.online = Boolean(server);
    if (!server && info.evaluators.some(e => e.encoder) && !this.picker) this.showModels(info, initial?.checkpoints);
    const { seats } = info;
    for (const removed of this.rows.splice(seats.length)) removed.row.remove();
    seats.forEach((title, index) => {
      let item = this.rows[index];
      if (!item) {
        item = seatRow(this.id, index, info, this.files, this.online, initial?.players[index]);
        this.rows.push(item);
        this.container.append(item.row);
      }
      item.describe(server?.random ? "Player " + (index + 1) : title);
    });
  }

  showModels(info: OpenGame["info"], current?: readonly Checkpoint[]) {
    this.picker = checkpointPicker(this.id, info, current, files => {
      this.files = files;
      for (const row of this.rows) row.setFiles(files);
    });
    this.container.append(this.picker.fields);
  }

  read(): SeatPlan[] { return this.rows.map(item => item.read()); }

  async local(): Promise<LocalAI> {
    const checkpoints = await this.picker?.read();
    const players = this.rows.map(item => item.local());
    return { players, checkpoints };
  }
}
