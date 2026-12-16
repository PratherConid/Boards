import { currentRoot, engineMove, type Analysis, type EngineChoice, type SearchRoot } from "../ai/protocol.js";
import type { Move } from "../core/move.js";
import type { RandomSelfPlay } from "../match/self-play.js";
import { AiPlayers } from "./ai-players.js";
import { AiSearch, type Position } from "./ai-search.js";
import { showAnalysis } from "./analysis.js";
import { element } from "./dom.js";
import { engineFields } from "./engine-fields.js";
import type { MatchAccess } from "./match-access.js";

interface Context extends Position {
  blocked: boolean;
  selfPlay?: RandomSelfPlay["mode"];
  canPlay: boolean;
}

function isCurrent(root: SearchRoot, { match, node, draft, blocked }: Context) {
  return !blocked && currentRoot(root, match.id, match.session, node, draft);
}

export class AiPanel {
  private readonly search = new AiSearch();
  private readonly paused = new WeakSet<MatchAccess>();
  private readonly forms = new WeakMap<MatchAccess, ReturnType<typeof engineFields>>();
  private readonly players = new AiPlayers(() => {
    this.stop();
    this.error = undefined;
    this.fields?.setFiles(this.context?.match.localAI.checkpoints);
    this.render();
  });
  private readonly pauseButton = element<HTMLButtonElement>("pause-ai");
  private readonly analyzeButton = element<HTMLButtonElement>("ai-analyze");
  private readonly playButton = element<HTMLButtonElement>("ai-play");
  private readonly stopButton = element<HTMLButtonElement>("ai-stop");
  private readonly count = element<HTMLInputElement>("ai-count");
  private readonly status = element("ai-status");
  private readonly result = element("ai-result");
  private readonly showControl = element<HTMLInputElement>("ai-control");
  private context?: Context;
  private reviewNode?: number;
  private fields?: ReturnType<typeof engineFields>;
  private job?: SearchRoot;
  private shown?: Analysis;
  private sample?: string;
  private submitting?: SearchRoot;
  private error?: string;
  private sequence?: { remaining: number; variation: boolean };
  private autoJob = false;

  constructor(
    private readonly render: () => void,
    private readonly submit: (decision: Move, variation: boolean) => Promise<void>,
    private readonly feedback: (message: string) => void,
  ) {
    this.pauseButton.onclick = () => {
      const match = this.context!.match;
      if (this.paused.delete(match)) this.reviewNode = undefined;
      else this.pause();
      this.render();
    };
    this.stopButton.onclick = element("stop-ai-run").onclick = () => { this.stop(); this.render(); };
    this.showControl.onchange = () => this.render();
    this.analyzeButton.onclick = () => this.request(false, undefined, 1, Boolean(this.shown));
    this.playButton.onclick = () => this.request(true, undefined, this.count.valueAsNumber);
    this.count.oninput = () => this.playButton.textContent = this.count.valueAsNumber > 1 ? "Play AI moves" : "Play AI move";
  }

  get control() { return this.showControl.checked ? this.shown?.ownership?.points : undefined; }
  get running() { return Boolean(this.job || this.sequence); }

  private automatic(match: MatchAccess, node: number, selfPlay = false) {
    const { players } = match.localAI;
    if (!players || this.paused.has(match)) return;
    const { game, head } = match.session;
    const actor = game.actor(node);
    if (actor === null || !players[actor]) return;
    // A running variation can reuse recorded nodes without becoming passive review.
    if (!selfPlay && node !== head && (node === this.reviewNode || game.isAncestor(node, head))) return;
    return players[actor];
  }

  controls(match: MatchAccess, node: number) {
    return Boolean(this.automatic(match, node));
  }

  navigate(match: MatchAccess, node: number) {
    if (this.running) this.stop();
    // Browsing a recorded reply must not immediately play it again. Playing
    // into the same variation, or visiting its unfinished tip, invites a reply.
    const game = match.session.game;
    this.reviewNode = game.describe(node).children.length ? node : undefined;
  }

  stop() {
    this.sequence = undefined;
    this.job = undefined;
    this.autoJob = false;
    this.search.stop();
  }

  pause() {
    const match = this.context?.match;
    if (match?.localAI.players?.some(Boolean)) this.paused.add(match);
    if (this.running) this.stop();
  }

  private open(match: MatchAccess) {
    this.showControl.checked = false;
    this.count.value = "1";
    this.playButton.textContent = "Play AI move";
    let form = this.forms.get(match);
    if (!form) {
      form = engineFields("ai", match.session.game.info, match.localAI.checkpoints);
      this.forms.set(match, form);
      form.fields.onchange = form.fields.oninput = () => {
        if (match !== this.context?.match) return;
        if (this.running && !this.autoJob) this.stop();
        this.error = this.sample = undefined;
        this.render();
      };
    }
    this.fields = form;
    element("ai-settings").replaceChildren(form.fields);
  }

  private present(report?: Analysis, cached = false) {
    if (report === this.shown) return;
    this.shown = report;
    this.result.replaceChildren();
    element("ai-overlay").hidden = !report?.ownership;
    if (!report) return;
    const { match, node, draft } = this.context!;
    const { game } = match.session;
    if (report.ownership) {
      const pieces = game.view(node).pieces;
      const visible = report.ownership.points.some((point, index) => point && !pieces[index]);
      element("ai-samples").textContent = visible
        ? `Larger squares mean stronger agreement across ${report.ownership.samples} search samples.`
        : "No empty sites have a majority estimate yet.";
    }
    this.result.append(showAnalysis(game, node, draft, report));
    this.status.textContent = `${report.visits} ${report.visits === 1 ? "visit" : "visits"}` + (report.reusedVisits ? ` · ${report.reusedVisits} reused` : "")
      + (cached ? " · cached" : "");
  }

  sync(context: Context) {
    const { match, node, blocked, draft, canPlay, selfPlay } = context;
    const { game } = match.session;
    const changed = match !== this.context?.match;
    if (node !== this.reviewNode) this.reviewNode = undefined;
    if (changed || (this.job && !isCurrent(this.job, context))) this.stop();
    if (changed || node !== this.context?.node || draft !== this.context?.draft) this.error = this.sample = undefined;
    this.context = context;
    if (changed) this.open(match);
    if (changed) this.players.open(match);
    else if (match.online) this.players.describe(match);
    const ready = !blocked && game.isDecision(node);
    this.pauseButton.hidden = match.online || !match.engines?.some(Boolean) || !game.isDecision(node);
    this.pauseButton.disabled = blocked || Boolean(draft.length || this.sequence);
    this.pauseButton.textContent = this.paused.has(match) ? "Resume AI" : "Pause AI";
    const automatic = this.automatic(match, node, Boolean(selfPlay));
    if (ready && automatic && !draft.length && !this.running && this.submitting?.match !== match.id) {
      this.launch(automatic, true, true, false);
    }
    const manualBlocked = blocked || Boolean(selfPlay) || this.running;
    this.players.block(manualBlocked || Boolean(draft.length));
    this.analyzeButton.disabled = !ready || manualBlocked;
    this.playButton.disabled = this.analyzeButton.disabled || !canPlay;
    this.stopButton.hidden = !this.running || this.autoJob;
    element("stop-ai-run").hidden = !this.sequence;
    let saved: Analysis | undefined;
    if (ready && !manualBlocked && !this.error) {
      try { saved = this.search.lookup(context, this.fields!.read()); }
      catch { /* The budget or temperature may be mid-edit. */ }
    }
    this.present(saved, true);
    const direct = this.fields!.direct();
    this.analyzeButton.textContent = direct ? "Sample move" : this.shown ? "Analyze again" : "Analyze";
    if (!this.shown) this.status.textContent = this.error ?? (this.sequence ? `AI moves remaining · ${this.sequence.remaining}`
      : this.running ? "Searching…" : !ready ? "Choose a playable position to analyze."
      : selfPlay && this.paused.has(match) ? "AI paused during self-play." : selfPlay ? "Self-play in progress."
      : direct ? this.sample ?? "Each play draws a fresh move without search."
      : draft.length ? "Analyze the remaining selections in this move." : "Analyze the position shown on the board.");
  }

  temperature(value: number) {
    this.fields!.temperature.value = String(value);
    this.fields!.temperature.dispatchEvent(new Event("change", { bubbles: true }));
    this.feedback(`Temperature set to ${value}.`);
  }

  request(play: boolean, visits?: number, count = 1, refresh = false) {
    try {
      if (!this.context || this.context.blocked || this.context.selfPlay || this.running) throw new Error("A request is already in progress.");
      if (play && !this.context.canPlay) throw new Error("You cannot play from this position.");
      if (!Number.isSafeInteger(count) || count < 1) throw new Error("Choose a positive whole number of moves.");
      if (visits !== undefined) this.fields!.visits.value = String(visits);
      const settings = this.fields!.read();
      if (count > 1) {
        this.pause();
        this.sequence = { remaining: count, variation: this.context.node !== this.context.match.session.head };
      }
      this.launch(settings, play, false, refresh);
      this.render();
    } catch (error) {
      this.fail(error);
    }
  }

  private fail(error: unknown) {
    this.feedback((error as Error).message);
    this.status.textContent = this.error = (error as Error).message;
  }

  private launch(settings: EngineChoice, play: boolean, automatic: boolean, refresh: boolean) {
    const context = this.context!;
    const { match } = context;
    const live = play && context.node === match.session.head && !this.sequence?.variation && context.selfPlay !== "variation";
    const { root, result, cached } = this.search.start(context, settings, live, refresh);
    this.job = root;
    this.autoJob = automatic;
    this.error = undefined;
    const sequence = this.sequence;
    void result.then(async report => {
      if (this.job !== root) return;
      this.job = undefined;
      this.autoJob = false;
      if (!report || !isCurrent(root, this.context!) || (play && !automatic && !this.context!.canPlay)) {
        this.sequence = undefined;
        return;
      }
      if (!play) {
        if ("sample" in report) {
          this.sample = "Sampled move · " + report.sample.label;
          this.feedback(this.sample);
          return;
        }
        this.present(report, cached);
        const first = report.candidates[0];
        this.feedback(`${first.label} · ${first.visits} of ${report.visits} visits`);
        return;
      }
      this.submitting = root;
      await this.submit(engineMove(report, settings.temperature), sequence?.variation ?? false);
      if (!sequence || sequence !== this.sequence) return;
      const next = this.context!;
      if (--sequence.remaining === 0 || !next.canPlay || next.match !== match || match.session.revision > root.revision + 1) {
        this.sequence = undefined;
        return;
      }
      // Yield even when the next move is cached. Navigation and Escape
      // cancel the continuation before it can submit another move.
      const revision = match.session.revision;
      requestAnimationFrame(() => {
        if (this.sequence !== sequence) return;
        const current = this.context!;
        if (match === current.match && current.node === next.node && revision === match.session.revision
          && current.canPlay && !current.draft.length) this.launch(settings, true, false, false);
        else this.sequence = undefined;
        this.render();
      });
    }).catch(error => {
      if (this.job !== root && this.submitting !== root) return;
      if (match === this.context?.match) {
        this.pause();
        this.fail(error);
      }
    }).finally(() => {
      if (root === this.job) this.job = undefined;
      if (root === this.submitting) this.submitting = undefined;
      if (match === this.context?.match) this.render();
    });
  }
}
