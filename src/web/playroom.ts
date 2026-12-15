import type { ActionView, Move } from "../core/move.js";
import type { OpenGame } from "../games/catalog.js";
import { AiPanel } from "./ai-panel.js";
import { BoardSurface } from "./board/surface.js";
import { ChatPanel } from "./chat-panel.js";
import { chooseResignation } from "./resignation.js";
import { updateClocks } from "./clock.js";
import { element } from "./dom.js";
import { branchPath, jumpByPlies } from "./history.js";
import type { MatchAccess } from "./match-access.js";
import { PlayroomView } from "./playroom-view.js";

const hideAction: ActionView = { vertices: [], options: [], finish: 0, canFinish: false, finishLabel: "Finish" };

export class Playroom {
  private readonly ai = new AiPanel(() => this.render(), (move, variation) => this.commit(move, variation), text => this.feedback(text));
  private readonly chat = new ChatPanel(message => this.feedback(message));
  private readonly board = new BoardSurface(element("board"), id => { void this.select(id); });
  private readonly view = new PlayroomView(
    this.board, action => { void this.select(action); }, node => this.go(node), {
      rewind: () => { void this.run(() => this.rewind()); },
      resign: () => { void this.run(() => this.resign()); },
    },
  );
  private current?: MatchAccess;
  private viewed = 0;
  private lastHead = 0;
  private lastRevision = 0;
  private lastRewindTarget?: number;
  private draft: number[] = [];
  private selfPlayFrame?: number;
  private readonly pending = new Set<MatchAccess>();
  private readonly lockedViews = new Set<string>();
  private lineAnchor = 0;
  private line?: { game: OpenGame; anchor: number; size: number; path: readonly number[] };

  constructor(private readonly changed: () => void) {
    this.when("back-ten", () => this.jump(-10));
    this.when("forward-ten", () => this.jump(10));
    this.when("previous-node", () => this.navigateParent());
    this.when("next-node", () => this.navigateChild());
    this.when("first-node", () => this.show(0));
    this.when("last-node", () => this.navigateEnd());
    this.when("live-node", () => this.live());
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
      const { id } = this.ready();
      if (this.lockedViews.has(id)) this.lockedViews.delete(id);
      else this.lockedViews.add(id);
      this.applyViewLock(id);
    });
    window.setInterval(() => {
      if (!this.current?.session.clock) return;
      if (!this.current.online && this.current.tick()) this.update();
      else updateClocks(this.current, element("workspace"));
    }, 250);
    window.addEventListener("keydown", event => {
      if (event.key === "Escape" && !event.defaultPrevented && (this.draft.length || this.playing || this.ai.running) && !document.querySelector("dialog[open]")) {
        event.preventDefault();
        this.cancel();
      }
    });
  }

  clearChatDrafts(): void {
    this.chat.clearDrafts();
    if (this.current && !this.current.online) this.chat.render(this.current);
  }

  get match() { return this.current; }
  get node() { return this.viewed; }
  private get busy(): boolean { return Boolean(this.current && this.pending.has(this.current)); }
  private get playing(): boolean { return this.selfPlayFrame !== undefined; }
  private ready(): MatchAccess {
    if (!this.current) throw new Error("Open a game first.");
    return this.current;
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

  private applyViewLock(matchId: string): void {
    const locked = this.lockedViews.has(matchId);
    this.board.setLocked(locked);
    element("lock-view").setAttribute("aria-pressed", String(locked));
  }

  open(access: MatchAccess): void {
    this.stopSelfPlay();
    if (this.ai.running) this.ai.stop();
    this.current = access;
    this.applyViewLock(access.id);
    this.lineAnchor = this.lastHead = this.viewed = access.session.head;
    this.lastRevision = access.session.revision;
    this.lastRewindTarget = access.online ? access.pendingRewindTarget : undefined;
    this.draft = [];
    this.feedback("");
    this.render();
    this.changed();
  }

  update(): void {
    if (!this.current) return;
    this.stopSelfPlay();
    const { head, revision } = this.current.session;
    if (revision !== this.lastRevision) {
      const pending = this.current.online ? this.current.pendingRewindTarget : undefined;
      const reviewingRewind = this.viewed === this.lastRewindTarget && pending === undefined;
      if ((this.viewed === this.lastHead || reviewingRewind) && head !== this.lastHead) {
        this.lineAnchor = this.viewed = head;
      }
      this.lastRevision = revision;
      this.lastHead = head;
      this.lastRewindTarget = pending;
      this.draft = [];
    }
    this.render();
    this.changed();
  }

  go(node: number): void {
    this.ready().session.game.describe(node);
    this.lineAnchor = node;
    this.show(node);
  }

  private show(node: number): void {
    this.ai.navigate(node);
    if (this.playing) {
      this.stopSelfPlay();
      this.changed();
    }
    this.viewed = node;
    this.draft = [];
    this.render();
  }

  live(): void { this.go(this.ready().session.head); }

  private jump(plies: number): void {
    this.show(jumpByPlies(this.ready().session.game, this.historyPath(), this.viewed, plies));
  }

  navigateParent(): void {
    const { game } = this.ready().session;
    this.show(game.describe(this.viewed).parent ?? this.viewed);
  }

  navigateChild(): void {
    const path = this.historyPath();
    this.show(path[path.indexOf(this.viewed) + 1] ?? this.viewed);
  }

  navigateEnd(): void {
    this.show(this.historyPath().at(-1)!);
  }

  private historyPath(): readonly number[] {
    const { game } = this.ready().session;
    const anchor = this.lineAnchor;
    if (this.line?.game !== game || this.line.anchor !== anchor || this.line.size !== game.size) {
      this.line = { game, anchor, size: game.size, path: branchPath(game, anchor) };
    }
    return this.line.path;
  }

  search(play: boolean, visits?: number, count?: number) { this.ai.request(play, visits, count); }
  temperature(value: number) { this.ai.temperature(value); }

  toggleSelfPlay(): void {
    if (this.playing) return this.cancel();
    const match = this.ready();
    if (match.online) throw new Error("Self-play is only available in local games.");
    if (this.busy) throw new Error("A request is already in progress.");
    const { session } = match;
    const run = match.startSelfPlay(this.viewed);
    this.ai.pause();
    this.draft = [];
    const tick = () => {
      try {
        const more = run.advance();
        this.lineAnchor = this.viewed = run.node;
        this.lastHead = session.head;
        this.lastRevision = session.revision;
        if (!more) return this.update();
        this.view.renderProgress(match, this.viewed);
        this.selfPlayFrame = requestAnimationFrame(tick);
      } catch (error) {
        this.lineAnchor = this.viewed = run.node;
        this.update();
        this.feedback((error as Error).message);
      }
    };
    this.selfPlayFrame = requestAnimationFrame(tick);
    this.render();
  }

  private stopSelfPlay(): void {
    if (this.selfPlayFrame === undefined) return;
    cancelAnimationFrame(this.selfPlayFrame);
    this.selfPlayFrame = undefined;
  }

  cancel(): void {
    if (this.ai.running) this.ai.pause();
    this.draft = [];
    if (this.playing) this.update();
    else this.render();
  }

  private canDecide(): boolean {
    if (!this.current || this.busy || this.playing) return false;
    const { game, head } = this.current.session;
    if (!game.isDecision(this.viewed) || this.ai.controls(this.current, this.viewed)) return false;
    if (this.viewed !== head) return this.current.canVary();
    return this.current.canPlay(game.view(this.viewed).actor!);
  }

  actions(): ActionView {
    return this.canDecide() ? this.ready().session.game.actions(this.viewed, this.draft) : hideAction;
  }

  commandTargets(targets: readonly string[]): string[] {
    if (!this.canDecide()) return [];
    const { game } = this.ready().session;
    try {
      const next = game.selectLabels(this.viewed, this.draft, targets);
      const { vertices, options } = game.actions(this.viewed, next);
      return [...vertices.map(id => game.info.board.vertices[id].label), ...options.map(option => option.id)];
    } catch { return []; }
  }

  async select(id: number): Promise<void> {
    await this.run(async () => {
      const current = this.actions();
      if (!current.vertices.includes(id) && !current.options.some(option => option.action === id)) return;
      this.draft = [...this.draft, id];
      const next = this.actions();
      if (next.canFinish && !next.vertices.length && !next.options.length) await this.finish();
      else this.render();
    });
  }

  async selectLabels(targets: readonly string[]): Promise<void> {
    if (!this.canDecide()) throw new Error("There is no move to submit from this view.");
    const { game } = this.ready().session;
    this.draft = game.selectLabels(this.viewed, this.draft, targets);
    const actions = this.actions();
    if (actions.canFinish && !actions.vertices.length && !actions.options.length) await this.finish();
    else this.render();
  }

  async finish(): Promise<void> {
    const actions = this.actions();
    if (!actions.canFinish) throw new Error("Complete the move before submitting.");
    await this.commit([...this.draft, actions.finish]);
  }

  private async commit(decision: Move | number[], variation = false): Promise<void> {
    const match = this.ready();
    const from = this.viewed;
    const { head, revision } = match.session;
    await this.transact(async () => {
      if (variation || from !== head) {
        const next = await match.vary(from, decision);
        if (match === this.current && this.viewed === from) {
          this.lineAnchor = this.viewed = next;
        }
      } else await match.submit(revision, decision);
    });
  }

  async pass(): Promise<void> {
    if (this.draft.length || this.actions().finishLabel !== "Pass") throw new Error("Passing is unavailable.");
    await this.finish();
  }

  async resign(): Promise<void> {
    if (this.playing) this.cancel();
    const match = this.ready();
    const { revision, head } = match.session;
    if (!match.resignableSeats.length || this.viewed !== head) throw new Error("Resign from a permitted live game.");
    const seat = await chooseResignation(match);
    if (seat === undefined || match !== this.current) return;
    await this.transact(() => match.resign(revision, seat));
  }

  async draw(): Promise<void> {
    if (this.playing) this.cancel();
    const match = this.ready();
    if (match.online || !match.session.game.info.allowAgreedDraw || this.viewed !== match.session.head) {
      throw new Error("Draw by agreement is available in the live local game. For an online match, use the Game panel.");
    }
    if (!window.confirm("Do both players agree to a draw?")) return;
    await this.transact(() => match.agreeDraw(match.session.revision));
  }

  async rewind(): Promise<void> {
    const match = this.ready();
    if (!match.online) throw new Error("Rewind is only available in online games.");
    const target = match.rewindTarget(this.viewed);
    if (target === null) {
      throw new Error("Choose an earlier playable position on the live line.");
    }
    this.ai.pause();
    await this.transact(async () => {
      const settled = await match.rewind(match.session.revision, target);
      if (settled !== undefined && match === this.current && this.viewed === target) {
        this.lineAnchor = this.viewed = settled;
      }
    });
  }

  private async transact(action: () => Promise<void>): Promise<void> {
    const match = this.ready();
    if (this.pending.has(match)) throw new Error("A request is already in progress.");
    this.pending.add(match);
    this.render();
    try {
      await action();
      if (match === this.current) this.draft = [];
    } catch (error) {
      if (match === this.current) throw error;
    } finally {
      this.pending.delete(match);
      if (match === this.current) this.update();
    }
  }

  private render(): void {
    if (!this.current) return;
    this.chat.render(this.current);
    this.ai.sync({
      match: this.current, node: this.viewed, draft: this.draft,
      blocked: this.busy || this.playing, canPlay: this.canDecide(),
    });
    this.view.render({
      match: this.current, viewed: this.viewed, path: this.historyPath(), busy: this.busy,
      draft: this.draft, actions: this.actions(), playing: this.playing, control: this.ai.control,
    });
  }
}
