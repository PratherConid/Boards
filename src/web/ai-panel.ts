import { AgentClient } from "../ai/client.js";
import { currentRoot, engineMove, requestSearch, type EngineSettings, type SearchRoot, type Ownership } from "../ai/protocol.js";
import type { Move } from "../core/move.js";
import { AiPlayers } from "./ai-players.js";
import { showAnalysis } from "./analysis.js";
import { element } from "./dom.js";
import { engineFields } from "./engine-fields.js";
import type { MatchAccess } from "./match-access.js";

interface Context {
  match: MatchAccess;
  node: number;
  draft: readonly number[];
  blocked: boolean;
  canPlay: boolean;
}

function isCurrent(root: SearchRoot, { match, node, draft, blocked }: Context) {
  return !blocked && currentRoot(root, match.id, match.session, node, draft);
}

export class AiPanel {
  private readonly client = new AgentClient((receive, failed) => {
    const worker = new Worker("/build/ai-worker.js", { type: "module" });
    worker.onmessage = event => receive(event.data);
    worker.onerror = event => failed(event.message || "The analysis worker could not start.");
    return { send: request => worker.postMessage(request), stop: () => worker.terminate() };
  });
  private readonly players = new AiPlayers(() => {
    this.stop();
    this.shown = undefined;
    this.error = undefined;
    this.result.replaceChildren();
    this.render();
  });
  private readonly paused = new WeakSet<MatchAccess>();
  private readonly pauseButton = element<HTMLButtonElement>("pause-ai");
  private readonly analyzeButton = element<HTMLButtonElement>("ai-analyze");
  private readonly playButton = element<HTMLButtonElement>("ai-play");
  private readonly stopButton = element<HTMLButtonElement>("ai-stop");
  private readonly status = element("ai-status");
  private readonly result = element("ai-result");
  private context?: Context;
  private fields?: ReturnType<typeof engineFields>;
  private job?: SearchRoot;
  private shown?: SearchRoot;
  private submitting?: SearchRoot;
  private error?: string;
  private overlay?: Ownership;
  private readonly showControl = element<HTMLInputElement>("ai-control");

  constructor(
    private readonly render: () => void,
    private readonly submit: (decision: Move) => Promise<void>,
    private readonly feedback: (message: string) => void,
  ) {
    this.pauseButton.onclick = () => {
      const match = this.context!.match;
      if (!this.paused.delete(match)) this.pause();
      this.render();
    };
    this.stopButton.onclick = () => { this.stop(); this.render(); };
    this.showControl.onchange = () => this.render();
    this.analyzeButton.onclick = () => this.request(false);
    this.playButton.onclick = () => this.request(true);
  }

  get control() { return this.shown && this.showControl.checked ? this.overlay?.points : undefined; }

  get running() { return Boolean(this.job); }

  private automatic(match: MatchAccess, node: number) {
    if (match.online || this.paused.has(match) || node !== match.session.head) return;
    const actor = match.session.game.actor(node);
    return actor === null ? undefined : match.engines?.[actor];
  }

  controls(match: MatchAccess, node: number) {
    return Boolean(this.automatic(match, node));
  }

  private stop() {
    this.job = undefined;
    this.client.stop();
  }

  pause() {
    if (this.context && !this.context.match.online && this.context.match.engines?.some(Boolean)) this.paused.add(this.context.match);
    if (this.job) this.stop();
  }

  sync(context: Context) {
    const { match, node, blocked, draft, canPlay } = context;
    const { game, head } = match.session;
    const changed = match !== this.context?.match;
    if (changed || (this.job && !isCurrent(this.job, context))) this.stop();
    if (changed || (this.shown && !isCurrent(this.shown, context))) {
      this.shown = undefined;
      this.result.replaceChildren();
    }
    if (changed || node !== this.context?.node || draft !== this.context?.draft) this.error = undefined;
    this.context = context;
    if (changed) {
      this.showControl.checked = false;
      this.fields = engineFields(game.info, "ai");
      element("ai-settings").replaceChildren(this.fields.fields);
    }
    if (changed || match.online) this.players.open(match);
    const ready = !blocked && game.isDecision(node);
    this.pauseButton.hidden = match.online || !match.engines?.some(Boolean) || !game.isDecision(head);
    this.pauseButton.disabled = blocked || draft.length > 0;
    this.pauseButton.textContent = this.paused.has(match) ? "Resume AI" : "Pause AI";
    const automatic = this.automatic(match, node);
    if (ready && automatic && !draft.length && !this.job && this.submitting?.match !== match.id) this.launch(automatic, true);
    this.players.block(blocked || Boolean(draft.length) || this.running);
    element("ai-overlay").hidden = !this.shown || !this.overlay;
    this.analyzeButton.disabled = !ready || this.running;
    this.playButton.disabled = this.analyzeButton.disabled || !canPlay;
    this.stopButton.hidden = !this.running || Boolean(automatic);
    if (!this.shown) this.status.textContent = this.error ?? (this.running ? "Searching…"
      : !ready ? "Choose a playable position to analyze."
      : draft.length ? "Analyze the remaining selections in this move." : "Analyze the position shown on the board.");
  }

  request(play: boolean, visits?: number) {
    try {
      if (!this.context || this.context.blocked || this.running) throw new Error("A request is already in progress.");
      if (play && !this.context.canPlay) throw new Error("You cannot play from this position.");
      this.launch(this.fields!.read(visits), play);
      this.render();
    } catch (error) {
      this.fail(error);
    }
  }

  private fail(error: unknown) {
    const message = (error as Error).message;
    this.feedback(message);
    this.status.textContent = this.error = message;
  }

  private launch(settings: EngineSettings, play: boolean) {
    const { match, node, draft } = this.context!;
    const request = requestSearch(match.id, match.session, node, settings, draft, play ? match.clockTime() : undefined);
    const root = this.job = request.root;
    this.error = undefined;
    this.shown = undefined;
    this.result.replaceChildren();
    const checkpoint = settings.model === "neural" ? match.localAI?.checkpoint?.weights : undefined;
    void this.client.search({ ...request, checkpoint, includeOwnership: !play }).then(async report => {
      if (!report || root !== this.job || !isCurrent(root, this.context!)) return;
      this.job = undefined;
      const first = report.candidates[0];
      if (play) {
        // Committing redraws the board before this promise settles. Don't
        // immediately start another search if the move was rejected.
        this.submitting = root;
        await this.submit(engineMove(report));
      } else {
        this.shown = root;
        this.overlay = report.ownership;
        if (this.overlay) {
          const pieces = match.session.game.view(node).pieces;
          const visible = this.overlay.points.some((point, index) => point && !pieces[index]);
          element("ai-samples").textContent = visible
            ? `Larger squares mean stronger agreement across ${this.overlay.samples} search samples.`
            : "No empty sites have a majority estimate yet.";
        }
        this.result.replaceChildren(showAnalysis(match.session.game, node, draft, report));
        this.status.textContent = `${report.visits} visits` + (report.reusedVisits ? ` · ${report.reusedVisits} reused` : "");
        this.feedback(`${first.label} · ${first.visits} of ${report.visits} visits`);
      }
    }).catch(error => {
      if (match !== this.context?.match || (this.job && this.job !== root)) return;
      this.pause();
      this.fail(error);
    }).finally(() => {
      if (root === this.job) this.job = undefined;
      if (root === this.submitting) this.submitting = undefined;
      if (match === this.context?.match || play) this.render();
    });
  }
}
