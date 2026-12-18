import type { ActionView, Move } from "../core/move.js";
import type { RandomSelfPlay } from "../match/self-play.js";
import { AiController } from "./ai-controller.js";
import { AiSearch } from "./ai-search.js";
import { AiPanel } from "./ai-panel.js";
import { BoardSurface } from "./board/surface.js";
import { GameViews, type GameView, type Destination } from "./game-view.js";
import { ChatPanel } from "./chat-panel.js";
import { chooseResignation } from "./resignation.js";
import { updateClocks } from "./clock.js";
import { element } from "./dom.js";
import type { MatchAccess } from "./match-access.js";
import { canDecide, playControls } from "./play-controls.js";
import { PlayroomView } from "./playroom-view.js";

const hideAction: ActionView = { vertices: [], options: [], finish: 0, canFinish: false, finishLabel: "Finish" };

export class Playroom {
  private readonly ai = new AiController(new AiSearch(), {
    changed: () => this.render(),
    feedback: text => this.feedback(text),
    defer: next => requestAnimationFrame(next),
    submit: async (move, variation) => {
      if (this.selfPlay) this.stepSelfPlay(this.selfPlay, move);
      else await this.commit(move, variation);
    },
  });
  private readonly panel = new AiPanel(this.ai, () => this.render(), text => this.feedback(text));
  private readonly chat = new ChatPanel(message => this.feedback(message));
  private readonly board = new BoardSurface(element("board"), id => { void this.select(id); });
  private readonly view = new PlayroomView(
    this.board, action => { void this.select(action); }, node => this.go(node), {
      rewind: () => { void this.run(() => this.rewind()); },
      resign: () => { void this.run(() => this.resign()); },
    },
  );
  private readonly views = new GameViews();
  private active?: GameView;
  private draft: number[] = [];
  private selfPlay?: RandomSelfPlay;
  private selfPlayFrame?: number;
  private readonly pending = new Set<MatchAccess>();

  constructor(private readonly changed: () => void) {
    this.when("back-ten", () => this.go({ plies: -10 }));
    this.when("forward-ten", () => this.go({ plies: 10 }));
    this.when("previous-node", () => this.go("back"));
    this.when("next-node", () => this.go("next"));
    this.when("first-node", () => this.go("first"));
    this.when("last-node", () => this.go("last"));
    this.when("live-node", () => this.go("live"));
    element<HTMLSelectElement>("branch-select").addEventListener("change", event => {
      const select = event.currentTarget as HTMLSelectElement;
      if (select.value) void this.run(() => this.go(Number(select.value)));
    });
    this.when("cancel-move", () => this.cancel());
    this.when("stop-self-play", () => this.cancel());
    this.when("finish-move", () => this.finish());
    this.when("draw-game", () => this.draw());
    this.when("reset-view", () => this.board.reset());
    this.when("zoom-in", () => this.board.changeZoom(1.25));
    this.when("zoom-out", () => this.board.changeZoom(.8));
    this.when("lock-view", () => {
      const { viewport } = this.place;
      viewport.locked = !viewport.locked;
      element("lock-view").setAttribute("aria-pressed", String(viewport.locked));
    });
    window.setInterval(() => {
      if (!this.match?.session.clock) return;
      if (!this.match.online && this.match.tick()) this.update();
      else updateClocks(this.match, element("workspace"));
    }, 250);
    window.addEventListener("keydown", event => {
      if (event.key === "Escape" && !event.defaultPrevented && (this.draft.length || this.playing || this.ai.running) && !document.querySelector("dialog[open]")) {
        event.preventDefault();
        this.cancel();
      }
    });
  }

  clearOnlineViews(): void {
    this.chat.clearOnlineDrafts();
    this.views.clearOnline();
  }

  get match() { return this.active?.match; }
  get node() { return this.place.viewed; }
  private get busy(): boolean { return Boolean(this.match && this.pending.has(this.match)); }
  private get playing(): boolean { return this.selfPlay !== undefined; }
  private get controls() { return playControls(this.place.match, this.node, this.busy || this.playing); }
  get canCopy() { return this.controls.canCopy; }
  private get place(): GameView {
    if (!this.active) throw new Error("Open a game first.");
    return this.active;
  }

  private when(id: string, action: () => unknown): void {
    element(id).addEventListener("click", () => { void this.run(action); });
  }

  async run<T>(action: () => T | Promise<T>): Promise<void> {
    try { await action(); } catch (error) { this.feedback((error as Error).message); }
  }

  feedback(text: string): void {
    const output = element("command-output");
    output.textContent = text;
    output.scrollTop = 0;
  }

  open(access: MatchAccess): void {
    if (this.match === access) {
      if (this.place.sync()) {
        this.draft = [];
        this.positionChanged();
        this.changed();
      }
      return;
    }
    this.stopSelfPlay();
    this.active = this.views.open(access);
    this.draft = [];
    this.feedback("");
    this.positionChanged(true);
    this.changed();
  }

  update(): void {
    if (!this.match) return;
    this.stopSelfPlay();
    if (this.place.sync()) this.draft = [];
    this.positionChanged();
    if (!this.match.online) this.changed();
  }

  updateChat(): void {
    if (this.match) this.chat.render(this.match);
  }

  go(to: Destination): void {
    const previous = this.node;
    this.place.navigate(to);
    const navigated = this.node !== previous || this.playing;
    if (navigated) {
      if (this.playing) {
        this.stopSelfPlay();
        this.changed();
      }
      this.draft = [];
    }
    this.positionChanged(navigated);
  }

  search(play: boolean, visits?: number, count?: number) { this.panel.request(play, visits, count); }
  temperature(value: number) { this.panel.temperature(value); }

  toggleSelfPlay(): void {
    if (this.playing) return this.cancel();
    const match = this.place.match;
    if (match.online) throw new Error("Self-play is only available in local games.");
    if (this.busy) throw new Error("A request is already in progress.");
    const run = match.startSelfPlay(this.node);
    if (this.ai.running) this.ai.stop();
    this.draft = [];
    this.selfPlay = run;
    this.scheduleSelfPlay(run);
    this.positionChanged();
  }

  private scheduleSelfPlay(run: RandomSelfPlay): void {
    this.selfPlayFrame = requestAnimationFrame(() => {
      this.selfPlayFrame = undefined;
      this.stepSelfPlay(run);
    });
  }

  private stepSelfPlay(run: RandomSelfPlay, reply?: Move): void {
    if (this.selfPlay !== run) return;
    try {
      const turn = reply ? run.acceptAI(reply) : run.advance();
      this.place.choose(run.node);
      this.place.sync();
      if (turn === "done") return this.update();
      if (turn === "human") this.scheduleSelfPlay(run);
      // A reply may hand control directly to another AI seat.
      if (reply || turn === "ai") this.positionChanged();
      else this.view.renderProgress(this.place.match, run.node);
    } catch (error) {
      if (reply) throw error;
      this.place.choose(run.node);
      this.update();
      this.feedback((error as Error).message);
    }
  }

  private stopSelfPlay(): void {
    if (this.selfPlayFrame !== undefined) cancelAnimationFrame(this.selfPlayFrame);
    this.selfPlayFrame = undefined;
    this.selfPlay = undefined;
  }

  cancel(): void {
    if (this.ai.running) this.ai.pause();
    this.draft = [];
    if (this.playing) this.update();
    else this.positionChanged();
  }

  private canDecide(): boolean {
    return !!this.match && canDecide(this.match, this.node, this.busy || this.playing)
      && !this.ai.controls(this.match, this.node);
  }

  actions(): ActionView {
    return this.canDecide() ? this.place.match.session.game.actions(this.node, this.draft) : hideAction;
  }

  commandTargets(targets: readonly string[]): string[] {
    if (!this.canDecide()) return [];
    const { game } = this.place.match.session;
    try {
      const next = game.selectLabels(this.node, this.draft, targets);
      const { vertices, options } = game.actions(this.node, next);
      return [...vertices.map(id => game.info.board.vertices[id].label), ...options.map(option => option.id)];
    } catch { return []; }
  }

  async select(id: number): Promise<void> {
    await this.run(async () => {
      const current = this.actions();
      if (!current.vertices.includes(id) && !current.options.some(option => option.action === id)) return;
      await this.choose([...this.draft, id]);
    });
  }

  async selectLabels(targets: readonly string[]): Promise<void> {
    if (!this.canDecide()) throw new Error("There is no move to submit from this view.");
    const { game } = this.place.match.session;
    await this.choose(game.selectLabels(this.node, this.draft, targets));
  }

  private async choose(draft: number[]): Promise<void> {
    this.draft = draft;
    const actions = this.actions();
    if (actions.canFinish && !actions.vertices.length && !actions.options.length) await this.finish();
    else this.positionChanged();
  }

  async finish(): Promise<void> {
    const actions = this.actions();
    if (!actions.canFinish) throw new Error("Complete the move before submitting.");
    await this.commit([...this.draft, actions.finish]);
  }

  private async commit(decision: Move | number[], variation = false): Promise<void> {
    const match = this.place.match;
    const from = this.node;
    const { head, revision } = match.session;
    await this.transact(async () => {
      if (variation || from !== head) {
        const next = await match.vary(from, decision);
        if (match === this.match && this.node === from) {
          this.place.choose(next);
        }
      } else await match.submit(revision, decision);
    });
  }

  async pass(): Promise<void> {
    if (this.draft.length || this.actions().finishLabel !== "Pass") throw new Error("Passing is unavailable.");
    await this.finish();
  }

  async resign(): Promise<void> {
    const match = this.place.match;
    const { revision } = match.session;
    if (!this.controls.canResign) throw new Error("Resign from a permitted live game.");
    const seat = await chooseResignation(match);
    if (seat === undefined || match !== this.match) return;
    if (revision !== match.session.revision || !this.controls.canResign) throw new Error("The game changed. Check the live position before resigning.");
    await this.transact(() => match.resign(revision, seat));
  }

  async draw(): Promise<void> {
    const match = this.place.match;
    if (match.online || !this.controls.canDraw) {
      throw new Error("Draw by agreement is available in the live local game. For an online match, open Control → Game.");
    }
    if (!window.confirm("Do both players agree to a draw?")) return;
    await this.transact(() => match.agreeDraw(match.session.revision));
  }

  async rewind(): Promise<void> {
    const match = this.place.match;
    if (!match.online) throw new Error("Rewind is only available in online games.");
    const target = this.controls.rewindTarget;
    if (target === null) {
      throw new Error("Choose an earlier playable position on the live line.");
    }
    this.ai.pause();
    await this.transact(async () => {
      const settled = await match.rewind(match.session.revision, target);
      if (settled !== undefined && match === this.match && this.node === target) {
        this.place.choose(settled);
      }
    });
  }

  private async transact(action: () => Promise<void>): Promise<void> {
    const match = this.place.match;
    if (this.pending.has(match)) throw new Error("A request is already in progress.");
    this.pending.add(match);
    this.positionChanged();
    try {
      await action();
      if (match === this.match) this.draft = [];
    } catch (error) {
      if (match === this.match) throw error;
    } finally {
      this.pending.delete(match);
      if (match === this.match) this.update();
    }
  }

  private positionChanged(navigated = false): void {
    if (!this.match) return;
    this.ai.positionChanged({
      match: this.match, node: this.node, draft: this.draft,
      blocked: this.busy, selfPlay: this.selfPlay?.mode,
    }, navigated);
    this.render();
  }

  private render(): void {
    if (!this.match) return;
    this.updateChat();
    this.panel.render(this.match);
    this.view.render({
      controls: this.controls,
      viewport: this.place.viewport, match: this.match, viewed: this.node, path: this.place.path, busy: this.busy,
      draft: this.draft, actions: this.actions(), playing: this.playing, control: this.panel.control,
    });
  }
}
