import { describeEngine } from "../ai/settings.js";
import { element, label } from "./dom.js";
import { serverInfo } from "./inference.js";
import type { MatchAccess } from "./match-access.js";
import { Seats } from "./setup/seats.js";

/** A local assignment belongs to the open match. Saved and online game
 * records never include a local weight file or a browser controller. */
export class AiPlayers {
  private readonly editor = new Seats("ai");
  private readonly panel = element<HTMLDetailsElement>("ai-local");
  private readonly form = element<HTMLFormElement>("ai-local-form");
  private readonly apply = element<HTMLButtonElement>("ai-apply");
  private readonly error = element("ai-error");
  private match?: MatchAccess;
  private blocked = false;

  constructor(private readonly changed: () => void) {
    this.form.onsubmit = event => {
      event.preventDefault();
      this.save();
    };
  }

  open(match: MatchAccess) {
    this.match = match;
    this.panel.open = false;
    this.panel.hidden = match.online;
    this.form.reset();
    this.editor.reset();
    this.error.textContent = "";
    if (!match.online) this.editor.render(match.session.game, undefined, match.engines);
    this.describe(match);
  }

  describe(match: MatchAccess) {
    const { info } = match.session.game;
    const lines = match.engines?.flatMap((e, index) => {
      if (!e) return [];
      const host = "host" in e ? e.host : "server";
      const engine = describeEngine(info.evaluators, e, serverInfo()?.engines[info.id]);
      return [label("p", `${info.seats[index]} AI · ${host} · ${engine}`, "panel-note")];
    }) ?? [];
    element("ai-players").replaceChildren(...lines);
  }

  block(value: boolean) {
    this.blocked = value;
    this.apply.disabled = this.blocked;
  }

  private save() {
    const match = this.match;
    if (!match || match.online || this.blocked) return;
    try {
      match.engines = this.editor.local();
      this.open(match);
      this.changed();
    } catch (error) {
      this.error.textContent = (error as Error).message;
    }
  }
}
