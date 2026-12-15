import { describeEngine } from "../ai/evaluators.js";
import { element, label } from "./dom.js";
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
  private loading = false;

  constructor(private readonly changed: () => void) {
    this.form.onsubmit = event => {
      event.preventDefault();
      void this.save();
    };
  }

  open(match: MatchAccess) {
    this.match = match;
    this.panel.open = false;
    const { info } = match.session.game;
    const supportsFiles = info.evaluators.some(e => e.encoder);
    this.panel.hidden = match.online && !supportsFiles;
    this.panel.querySelector("summary")!.textContent = match.online ? "Browser model for analysis" : "Local AI settings";
    this.form.reset();
    this.editor.reset();
    this.error.textContent = "";
    const { checkpoints, players } = match.localAI;
    if (players) this.editor.render(info, match.session.config, undefined, { checkpoints, players });
    else if (supportsFiles) this.editor.showModels(match.session.config, checkpoints);
    this.describe(match);
  }

  describe(match: MatchAccess) {
    const { info } = match.session.game;
    const lines = match.engines?.flatMap((e, index) => !e ? [] : [
      label("p", `${info.seats[index]} AI · ${match.localAI.players?.[index]?.host ?? "server"} · ${describeEngine(info.evaluators, e)}`, "panel-note"),
    ]) ?? [];
    element("ai-players").replaceChildren(...lines);
  }

  block(value: boolean) {
    this.blocked = value;
    this.apply.disabled = this.blocked || this.loading;
  }

  private async save() {
    const match = this.match;
    if (!match || this.blocked || this.loading) return;
    const { localAI } = match;
    this.loading = this.apply.disabled = true;
    try {
      const settings = await this.editor.local();
      if (this.match !== match || this.blocked) return;
      localAI.checkpoints = settings.checkpoints;
      if (!match.online) localAI.players = settings.players;
      this.open(match);
      this.changed();
    } catch (error) {
      if (this.match === match) this.error.textContent = (error as Error).message;
    } finally {
      this.loading = false;
      this.apply.disabled = this.blocked;
    }
  }
}
