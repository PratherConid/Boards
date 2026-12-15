import { readCheckpoint } from "../ai/checkpoint.js";
import { element, label } from "./dom.js";
import type { MatchAccess } from "./match-access.js";
import { Seats } from "./setup/seats.js";

/** A local assignment belongs to the open match. Saved and online game
 * records never include a local weight file or a browser controller. */
export class AiPlayers {
  private readonly editor = new Seats("ai");
  private readonly panel = element<HTMLDetailsElement>("ai-local");
  private readonly form = element<HTMLFormElement>("ai-local-form");
  private readonly file = element<HTMLInputElement>("ai-model-file");
  private readonly restore = element<HTMLButtonElement>("ai-restore");
  private readonly apply = element<HTMLButtonElement>("ai-apply");
  private readonly error = element("ai-error");
  private match?: MatchAccess;
  private blocked = false;
  private loading = false;
  private restoreBundled = false;

  constructor(private readonly changed: () => void) {
    this.form.onsubmit = event => {
      event.preventDefault();
      void this.save();
    };
    this.restore.onclick = () => {
      this.restoreBundled = true;
      this.file.value = "";
      this.modelCaption();
    };
    this.file.onchange = () => {
      this.restoreBundled = false;
      this.modelCaption();
    };
  }

  private modelCaption() {
    const current = this.match?.localAI?.checkpoint?.name;
    const selected = this.file.files?.[0];
    this.restore.hidden = this.restoreBundled || (!current && !selected);
    element("ai-model-name").textContent = selected ? "Ready to load" : this.restoreBundled
      ? "Ready to restore bundled model" : current ?? "Bundled model";
  }

  open(match: MatchAccess) {
    this.match = match;
    this.panel.open = false;
    this.panel.hidden = !match.localAI;
    this.restoreBundled = false;
    this.form.reset();
    this.editor.reset();
    this.error.textContent = "";
    const { info } = match.session.game;
    if (match.localAI) {
      this.editor.render(info, false, false, match.engines);
      element("ai-checkpoint").hidden = !info.trainedModel;
      this.modelCaption();
    }
    const lines = match.engines?.flatMap((e, index) => !e ? [] : [
      label("p", `${info.seats[index]} AI · ${e.model} · ${e.visits} visits`, "panel-note"),
    ]) ?? [];
    element("ai-players").replaceChildren(...lines);
  }

  block(value: boolean) {
    this.blocked = value;
    this.apply.disabled = this.blocked || this.loading;
  }

  private async save() {
    const match = this.match;
    if (!match?.localAI || this.blocked || this.loading) return;
    const { localAI, session } = match;
    this.loading = this.apply.disabled = true;
    try {
      const players = this.editor.local();
      let checkpoint = this.restoreBundled ? undefined : localAI.checkpoint;
      const file = this.file.files?.[0];
      if (file) {
        const source = await file.text();
        if (this.match !== match || this.blocked) return;
        checkpoint = { name: file.name, weights: readCheckpoint(source, session.config) };
      }
      localAI.checkpoint = checkpoint;
      localAI.players = players;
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
