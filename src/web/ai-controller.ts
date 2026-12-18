import { describeChoice, evaluationOf, type Evaluation, type SearchOperation, type SearchRoot } from "../ai/protocol.js";
import type { EngineChoice } from "../ai/types.js";
import type { Move } from "../core/move.js";
import { engineMove } from "../ai/decision.js";
import { currentRoot } from "../match/engine.js";
import type { RandomSelfPlay } from "../match/self-play.js";
import type { AiSearch, Position } from "./ai-search.js";
import type { MatchAccess } from "./match-access.js";
import { canDecide } from "./play-controls.js";

interface Context extends Position {
  blocked: boolean;
  selfPlay?: RandomSelfPlay["mode"];
}

interface Effects {
  changed(): void;
  submit(move: Move, variation: boolean): Promise<void>;
  feedback(text: string): void;
  defer(next: () => void): void;
}

/** Match events drive searches. Reading the state never schedules a turn. */
export class AiController {
  private context?: Context;
  private reviewNode?: number;
  private readonly paused = new WeakSet<MatchAccess>();
  private readonly submitting = new WeakSet<MatchAccess>();
  private job?: { root: SearchRoot; automatic: boolean };
  private sequence?: { remaining: number; variation: boolean };
  private choice?: string;
  private error?: string;
  private fresh?: Evaluation;
  private interim?: Evaluation;

  constructor(private readonly search: Pick<AiSearch, "start" | "lookup" | "stop">, private readonly effects: Effects) {}

  get running() { return Boolean(this.job || this.sequence); }

  private automatic(match: MatchAccess, node: number, selfPlay = false) {
    if (match.online || this.paused.has(match)) return;
    const { game, head } = match.session;
    const actor = game.actor(node);
    if (actor === null || !match.engines[actor]) return;
    // A running variation can reuse recorded nodes without becoming passive review.
    if (!selfPlay && node !== head && (node === this.reviewNode || game.isAncestor(node, head))) return;
    return match.engines[actor];
  }

  controls(match: MatchAccess, node: number) {
    return Boolean(this.automatic(match, node));
  }

  private get canPlay() {
    const { match, node, blocked, selfPlay } = this.context!;
    return canDecide(match, node, blocked || Boolean(selfPlay)) && !this.controls(match, node);
  }

  snapshot(choice?: EngineChoice) {
    const { match, node, blocked, draft, selfPlay } = this.context!;
    const ready = !blocked && match.session.game.isDecision(node);
    const manualBlocked = blocked || Boolean(selfPlay) || this.running || this.submitting.has(match);
    const allowCache = !manualBlocked && (!this.choice || this.fresh);
    const report = ready && !this.error && choice
      ? this.interim ?? (allowCache ? this.search.lookup(this.context!, choice) : undefined) : undefined;
    return {
      match, node, blocked, draft, selfPlay, ready, manualBlocked, canPlay: this.canPlay,
      paused: this.paused.has(match), remaining: this.sequence?.remaining, running: this.running,
      automatic: this.job?.automatic, error: this.error, choice: this.choice,
      report, cached: !this.interim && report !== this.fresh,
    };
  }

  private current(root: SearchRoot) {
    const { match, node, draft, blocked } = this.context!;
    return !blocked && currentRoot(root, match.id, match.session, node, draft);
  }

  positionChanged(context: Context, navigated = false) {
    const { match, node, draft } = context;
    const previous = this.context;
    this.context = context;
    const switched = match !== previous?.match;
    if (switched || navigated) {
      // Browsing a recorded reply must not immediately play it again.
      this.reviewNode = match.session.game.describe(node).children.length ? node : undefined;
    } else if (node !== this.reviewNode) this.reviewNode = undefined;
    if (switched || (navigated && this.running) || (this.job && !this.current(this.job.root))) this.stop();
    if (switched || node !== previous?.node || draft !== previous?.draft) this.resetDisplay();
    this.schedule();
  }

  private schedule() {
    const { match, node, draft, blocked, selfPlay } = this.context!;
    if (blocked || draft.length || this.running || this.submitting.has(match) || !match.session.game.isDecision(node)) return;
    const settings = this.automatic(match, node, Boolean(selfPlay));
    if (settings) this.launch(settings, "play", true, false);
  }

  private resetDisplay() {
    this.error = this.choice = this.fresh = this.interim = undefined;
  }

  playersChanged() {
    // Discard the previous seats' search trees.
    // The next search starts with the new roster, even if the worker was idle.
    this.stop();
    this.resetDisplay();
    this.schedule();
    this.effects.changed();
  }

  settingsChanged() {
    if (this.running && !this.job?.automatic) this.stop();
    this.resetDisplay();
    this.effects.changed();
  }

  stop() {
    this.sequence = undefined;
    this.job = undefined;
    this.search.stop();
  }

  pause() {
    const match = this.context?.match;
    if (match && !match.online && match.engines.some(Boolean)) this.paused.add(match);
    if (this.running) this.stop();
  }

  togglePause() {
    if (this.paused.delete(this.context!.match)) {
      this.reviewNode = undefined;
      this.schedule();
    } else this.pause();
    this.effects.changed();
  }

  request(settings: EngineChoice, operation: SearchOperation, count: number, refresh: boolean) {
    const view = this.context;
    const play = operation === "play";
    if (!view || view.blocked || view.selfPlay || this.running || this.submitting.has(view.match)) {
      throw new Error("A request is already in progress.");
    }
    if (play && !this.canPlay) throw new Error("You cannot play from this position.");
    if (!Number.isSafeInteger(count) || count < 1) throw new Error("Choose a positive whole number of moves.");
    if (play && count > 1) {
      this.pause();
      this.sequence = { remaining: count, variation: view.node !== view.match.session.head };
    }
    this.launch(settings, operation, false, refresh);
    this.effects.changed();
  }

  fail(error: unknown) {
    this.error = (error as Error).message;
    this.effects.feedback(this.error);
    this.effects.changed();
  }

  private launch(settings: EngineChoice, operation: SearchOperation, automatic: boolean, refresh: boolean) {
    const context = this.context!;
    const { match } = context;
    const play = operation === "play";
    const live = play && context.node === match.session.head && !this.sequence?.variation && context.selfPlay !== "variation";
    let task;
    try {
      task = this.search.start(context, settings, { operation, live, refresh, progress: update => {
        if (this.job?.root !== root || !this.current(root)) return;
        this.interim = update;
        this.effects.changed();
      } });
    } catch (error) {
      this.pause();
      this.fail(error);
      return;
    }
    const { root, result, cached } = task;
    const sequence = this.sequence;
    this.job = { root, automatic };
    this.resetDisplay();
    void result.then(async report => {
      if (this.job?.root !== root) return;
      this.job = undefined;
      this.interim = undefined;
      if (!report || !this.current(root) || (play && !automatic && !this.canPlay)) {
        this.sequence = undefined;
        return;
      }
      if (play) {
        this.submitting.add(match);
        try {
          await this.effects.submit(engineMove(report, settings), sequence?.variation ?? false);
          if (sequence && this.sequence === sequence) this.continueSequence(match, root, settings);
        } catch (error) {
          if (match === this.context?.match) {
            this.pause();
            this.fail(error);
          }
        } finally {
          this.submitting.delete(match);
          if (match === this.context?.match) this.schedule();
        }
      } else {
        if (!cached) this.fresh = evaluationOf(report);
        if ("choice" in report) {
          this.choice = describeChoice(report);
          this.effects.feedback(this.choice);
        } else if ("policy" in report) {
          const first = report.candidates[0];
          this.effects.feedback(`${first.label} · ${first.visits} of ${report.visits} visits`);
        }
      }
    }).catch(error => {
      if (this.job?.root !== root) return;
      this.pause();
      this.fail(error);
    }).finally(() => {
      if (match === this.context?.match) this.effects.changed();
    });
  }

  private continueSequence(match: MatchAccess, root: SearchRoot, settings: EngineChoice) {
    const sequence = this.sequence;
    if (!sequence) return;
    const next = this.context!;
    if (--sequence.remaining === 0 || !this.canPlay || next.match !== match || match.session.revision > root.revision + 1) {
      this.sequence = undefined;
      return;
    }
    const revision = match.session.revision;
    // Even cached moves yield so that navigation or Escape can interrupt.
    this.effects.defer(() => {
      if (this.sequence !== sequence) return;
      const current = this.context!;
      if (match === current.match && current.node === next.node && revision === match.session.revision
        && this.canPlay && !current.draft.length) this.launch(settings, "play", false, false);
      else this.sequence = undefined;
      this.effects.changed();
    });
  }
}
