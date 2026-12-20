import { hasPolicy, type Evaluation } from "../ai/protocol.js";
import type { Preview } from "../ai/settings.js";
import type { EngineChoice } from "../ai/types.js";
import type { AiController } from "./ai-controller.js";
import { AiPlayers } from "./ai-players.js";
import { onBrowserModelsChanged } from "./browser-models.js";
import { showAnalysis } from "./analysis.js";
import { element } from "./dom.js";
import { engineFields } from "./engine-fields.js";
import type { MatchAccess } from "./match-access.js";

type Snapshot = ReturnType<AiController["snapshot"]>;

function statusText(state: Snapshot, preview: Preview, draftAllowed: boolean) {
  if (state.error) return state.error;
  if (state.remaining) return `AI moves remaining · ${state.remaining}`;
  const { report } = state;
  if (report) {
    const parts: string[] = [];
    if (state.running) parts.push("Searching…");
    if (state.choice) parts.push(state.choice);
    if (report.visits !== undefined) parts.push(`${report.visits} ${report.visits === 1 ? "visit" : "visits"}`);
    if (hasPolicy(report) && report.reusedVisits) parts.push(`${report.reusedVisits} reused`);
    if (state.cached) parts.push("cached");
    return parts.join(" · ") || "Position analysis";
  }
  if (state.running) return "Searching…";
  if (!state.ready) return "Choose a playable position to analyze.";
  if (state.selfPlay) return state.paused ? "AI paused during self-play." : "Self-play in progress.";
  if (state.choice) return state.choice + (preview === "analysis" ? " · No estimates returned" : "");
  if (preview === "sample") return "Each play draws a fresh move without search.";
  if (!draftAllowed && state.draft.length) return "Finish or cancel the current selection first.";
  if (preview === "suggestion") return "Ask for a move at the displayed position. Playing requests a fresh move.";
  return state.draft.length ? "Analyze the remaining selections in this move." : "Analyze the position shown on the board.";
}

export class AiPanel {
  private readonly forms = new WeakMap<MatchAccess, ReturnType<typeof engineFields>>();
  private readonly players = new AiPlayers(() => this.controller.playersChanged());
  private readonly pauseButton = element<HTMLButtonElement>("pause-ai");
  private readonly analyzeButton = element<HTMLButtonElement>("ai-analyze");
  private readonly live = element<HTMLInputElement>("ai-live");
  private readonly playButton = element<HTMLButtonElement>("ai-play");
  private readonly stopButton = element<HTMLButtonElement>("ai-stop");
  private readonly count = element<HTMLInputElement>("ai-count");
  private readonly status = element("ai-status");
  private readonly result = element("ai-result");
  private readonly showControl = element<HTMLInputElement>("ai-control");
  private match?: MatchAccess;
  private fields?: ReturnType<typeof engineFields>;
  private shown?: Evaluation;

  constructor(
    private readonly controller: AiController,
    private readonly redraw: () => void,
    private readonly feedback: (message: string) => void,
  ) {
    onBrowserModelsChanged(() => {
      if (this.fields?.refreshBrowserModels()) this.redraw();
    });
    this.pauseButton.onclick = () => controller.togglePause();
    this.stopButton.onclick = element("stop-ai-run").onclick = () => { controller.stop(); this.redraw(); };
    this.showControl.onchange = () => this.redraw();
    this.live.onchange = () => this.redraw();
    this.analyzeButton.onclick = () => this.request(false, undefined, 1, Boolean(this.shown));
    this.playButton.onclick = () => this.request(true, undefined, this.count.valueAsNumber);
    this.count.oninput = () => this.playButton.textContent = this.count.valueAsNumber > 1 ? "Play AI moves" : "Play AI move";
  }

  get control() { return this.showControl.checked ? this.shown?.ownership?.points : undefined; }

  private open(match: MatchAccess) {
    this.showControl.checked = false;
    this.live.checked = false;
    this.count.value = "1";
    this.playButton.textContent = "Play AI move";
    let form = this.forms.get(match);
    if (form) form.refreshBrowserModels();
    else {
      form = engineFields("ai", match.session.game);
      this.forms.set(match, form);
      form.fields.onchange = form.fields.oninput = () => {
        if (match === this.match) this.controller.settingsChanged();
      };
    }
    this.fields = form;
    element("ai-settings").replaceChildren(form.fields);
  }

  private present({ report, match, node, draft }: Snapshot) {
    if (report === this.shown) return;
    const expanded = Array.from(this.result.querySelectorAll("details"), item => item.open);
    this.shown = report;
    this.result.replaceChildren();
    element("ai-overlay").hidden = !report?.ownership;
    if (!report) return;
    const { game } = match.session;
    if (report.ownership) {
      const pieces = game.view(node).pieces;
      const visible = report.ownership.points.some((point, index) => point && !pieces[index]);
      element("ai-samples").textContent = !visible ? "No empty sites have a majority estimate yet."
        : report.ownership.samples === undefined ? "Larger squares mean stronger predicted ownership."
        : `Larger squares mean stronger agreement across ${report.ownership.samples} search samples.`;
    }
    this.result.append(showAnalysis(game, node, draft, report));
    this.result.querySelectorAll("details").forEach((item, index) => { item.open = expanded[index] ?? false; });
  }

  render(match: MatchAccess) {
    if (this.match !== match) {
      this.match = match;
      this.open(match);
      this.players.open(match);
    } else if (match.online) this.players.describe(match);
    let settings: EngineChoice | undefined;
    try { settings = this.fields!.read(); }
    catch { /* A setting may be mid-edit. */ }
    const state = this.controller.snapshot(settings);
    const { blocked, node, draft, paused, ready, manualBlocked, remaining, running } = state;
    this.pauseButton.hidden = match.online || !match.engines?.some(Boolean) || !match.session.game.isDecision(node);
    this.pauseButton.disabled = blocked || Boolean(draft.length || remaining);
    this.pauseButton.textContent = paused ? "Resume AI" : "Pause AI";
    this.players.block(manualBlocked || Boolean(draft.length));
    const options = this.fields!.review();
    element("ai-live-option").hidden = !options.continuous;
    this.live.disabled = !options.continuous || manualBlocked;
    const preview = options.continuous && this.live.checked ? "analysis" : options.preview;
    this.analyzeButton.disabled = !settings || !ready || manualBlocked || (!options.draft && draft.length > 0);
    this.playButton.disabled = this.analyzeButton.disabled || !state.canPlay;
    this.stopButton.hidden = !running || Boolean(state.automatic);
    element("stop-ai-run").hidden = !remaining;
    this.present(state);
    this.analyzeButton.textContent = preview === "sample" ? "Sample move" : preview === "suggestion" ? "Suggest move"
      : this.shown ? "Analyze again" : "Analyze";
    this.status.textContent = statusText(state, preview, options.draft);
  }

  temperature(value: number) {
    this.fields!.setTemperature(value);
    this.feedback(`Temperature set to ${value}.`);
  }

  request(play: boolean, visits?: number, count = 1, refresh = false) {
    try {
      if (visits !== undefined) this.fields!.setVisits(visits);
      const settings = this.fields!.read();
      const live = this.live.checked && this.fields!.review().continuous;
      this.controller.request(settings, play ? "play" : live ? "continuous" : "review", count, refresh);
    } catch (error) {
      this.controller.fail(error);
    }
  }
}
