import type { ActionView } from "../core/move.js";
import type { OpenGame } from "../games/catalog.js";
import { BoardSurface } from "./board/surface.js";
import { updateClocks } from "./clock.js";
import { element } from "./dom.js";
import { branchPath } from "./history.js";
import type { MatchAccess } from "./match-access.js";
import { PlayroomView } from "./playroom-view.js";

const hideAction: ActionView = { vertices: [], options: [], finish: 0, canFinish: false, finishLabel: "Finish" };

export class Playroom {
  private readonly board = new BoardSurface(element("board"), element("board-holder"), id => { void this.select(id); });
  private readonly view = new PlayroomView(this.board, action => { void this.select(action); }, node => this.go(node));
  private current?: MatchAccess;
  private viewed = 0;
  private lastHead = 0;
  private lastRevision = 0;
  private draft: number[] = [];
  private exploring = false;
  private readonly pending = new Set<MatchAccess>();
  private lineAnchor = 0;
  private line?: { game: OpenGame; anchor: number; size: number; path: readonly number[] };

  constructor(private readonly changed: () => void) {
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
    this.when("finish-move", () => this.finish());
    this.when("variation-mode", () => { this.exploring = true; this.render(); });
    this.when("rewind-node", () => this.rewind());
    this.when("resign-game", () => this.resign());
    this.when("draw-game", () => this.draw());
    this.when("reset-view", () => this.board.reset());
    this.when("zoom-in", () => this.board.changeZoom(1.25));
    this.when("zoom-out", () => this.board.changeZoom(.8));
    this.when("lock-view", () => element("lock-view").setAttribute("aria-pressed", String(this.board.lock())));
    this.when("find-vertex", () => {
      element("square-error").textContent = "";
      element<HTMLDialogElement>("square-dialog").showModal();
      element<HTMLInputElement>("square-label").select();
    });
    window.setInterval(() => {
      if (!this.current?.session.clock) return;
      if (this.current.tick?.()) this.update();
      else updateClocks(this.current, element("workspace"));
    }, 250);
    element<HTMLFormElement>("square-form").addEventListener("submit", event => {
      event.preventDefault();
      try {
        const target = this.board.findSquare(element<HTMLInputElement>("square-label").value);
        element<HTMLDialogElement>("square-dialog").close();
        this.board.focus(target);
      } catch (error) {
        element("square-error").textContent = (error as Error).message;
      }
    });
    window.addEventListener("keydown", event => {
      if (event.key === "Escape" && !event.defaultPrevented && this.draft.length && !document.querySelector("dialog[open]")) {
        event.preventDefault();
        this.cancel();
      }
    });
  }

  get match() { return this.current; }
  get node() { return this.viewed; }
  private get busy(): boolean { return Boolean(this.current && this.pending.has(this.current)); }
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

  feedback(text: string): void { element("command-output").textContent = text; }

  open(access: MatchAccess): void {
    this.current = access;
    this.lineAnchor = this.lastHead = this.viewed = access.session.head;
    this.lastRevision = access.session.revision;
    this.draft = [];
    this.exploring = false;
    this.feedback("");
    this.render();
    this.changed();
  }

  update(): void {
    if (!this.current) return;
    const { head, revision } = this.current.session;
    if (revision !== this.lastRevision) {
      if (this.viewed === this.lastHead && !this.exploring && head !== this.lastHead) {
        this.lineAnchor = this.viewed = head;
      }
      this.lastRevision = revision;
      this.lastHead = head;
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
    this.viewed = node;
    this.draft = [];
    this.exploring = false;
    this.render();
  }

  live(): void { this.go(this.ready().session.head); }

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

  cancel(): void { this.draft = []; this.render(); }

  private canDecide(): boolean {
    if (!this.current || this.busy) return false;
    const { game } = this.current.session;
    if (!game.isDecision(this.viewed)) return false;
    const actor = game.view(this.viewed).actor!;
    return this.exploring ? this.current.canVary()
      : this.viewed === this.current.session.head && this.current.canPlay(actor);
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
      this.draft.push(id);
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
    const match = this.ready();
    const decision = [...this.draft, actions.finish];
    const variation = this.exploring;
    const from = this.viewed;
    const revision = match.session.revision;
    await this.transact(async () => {
      if (variation) {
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
    const match = this.ready();
    if (!match.canResign() || this.viewed !== match.session.head || this.exploring) throw new Error("Resign from a permitted live game.");
    if (!window.confirm("Resign this game?")) return;
    await this.transact(() => match.resign(match.session.revision));
  }

  async draw(): Promise<void> {
    const match = this.ready();
    if (!match.agreeDraw || !match.session.game.info.allowAgreedDraw || this.exploring || this.viewed !== match.session.head) {
      throw new Error("Draw by agreement is available in the live local game. For an online match, use the Game panel.");
    }
    if (!window.confirm("Do both players agree to a draw?")) return;
    await this.transact(() => match.agreeDraw!(match.session.revision));
  }

  async rewind(): Promise<void> {
    const match = this.ready();
    if (!match.canRewind() || !match.session.game.isAncestor(this.viewed, match.session.head)) {
      throw new Error("Choose an earlier position on the live line.");
    }
    await this.transact(() => match.rewind(match.session.revision, this.viewed));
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
    this.view.render({
      match: this.current, viewed: this.viewed, path: this.historyPath(), exploring: this.exploring, busy: this.busy,
      draft: this.draft, actions: this.actions(),
    });
  }
}
