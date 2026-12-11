import type { NodeId } from "../core/game-tree.js";
import { patchOverview, type MatchMutation, type MatchOverview, type MatchUpdate, type OnlineMatchPatch, type OnlineMatchView } from "../match/protocol.js";
import { MatchSession, type Decision } from "../match/session.js";
import type { MatchAccess } from "./match-access.js";

export async function request<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`/api${path}`, body === undefined ? { cache: "no-store" } : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const type = response.headers.get("Content-Type") ?? "";
  if (!type.startsWith("application/json")) throw new Error("The online server did not respond with match data.");
  const data = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? "The server could not complete this request.");
  return data;
}

function requestId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), value => value.toString(16).padStart(2, "0")).join("");
}

export class RemoteMatch implements MatchAccess {
  readonly online = true;
  private updates?: EventSource;
  private retry?: ReturnType<typeof setTimeout>;
  private state: MatchOverview;
  private model: MatchSession;
  private disconnected = false;
  private receivedAt = performance.now();
  private readonly networkDown = () => {
    this.updates?.close();
    this.updates = undefined;
    this.markDisconnected();
  };
  private readonly networkUp = () => this.watch();

  constructor(view: OnlineMatchView, private readonly changed: () => void) {
    const { game, ...overview } = view;
    this.state = overview;
    this.model = new MatchSession(game.config, game.title, game);
  }

  get id(): string { return this.state.id; }
  get session(): MatchSession { return this.model; }
  get view(): MatchOverview { return this.state; }
  get names(): readonly (string | null)[] | undefined {
    const { mode, randomizeSeats, seats } = this.state;
    return randomizeSeats && (mode === "waiting" || mode === "cancelled") ? undefined : seats.map(slot => slot.user);
  }
  clockTime(): number { return this.state.serverTime + Math.floor(performance.now() - this.receivedAt); }
  get notice(): string | undefined {
    if (this.disconnected) return "Reconnecting…";
    if (this.state.mode === "waiting") return "Waiting for players";
    if (this.state.mode === "cancelled") return "Waiting room closed";
    if (this.state.rewind) return "Rewind vote pending";
    return undefined;
  }
  private eligible(): boolean {
    return this.state.viewerSeat !== null && this.state.mode === "playing" && !this.state.rewind && !this.disconnected
      && !this.session.game.view(this.session.head).resigned?.includes(this.state.viewerSeat);
  }
  canPlay(seat: number): boolean { return this.eligible() && this.state.viewerSeat === seat; }
  canResign(): boolean { return this.eligible(); }
  canRewind(): boolean { return this.eligible(); }
  canVary(): boolean { return this.state.mode === "finished" && this.state.viewerSeat !== null && !this.disconnected; }

  update(view: OnlineMatchView | OnlineMatchPatch): void {
    if (view.id !== this.id || view.sequence < this.state.sequence) return;
    if (view.sequence === this.state.sequence && !this.disconnected) return;
    if ("kind" in view) {
      const overview = patchOverview(this.state, view);
      const { start, nodes, ...header } = view.game;
      if (!this.model.synchronizeAfter(header, start, nodes)) throw new Error("The match update needs a fresh snapshot.");
      this.state = overview;
    } else {
      const { game, ...overview } = view;
      if (!this.model.synchronize(game)) this.model = new MatchSession(game.config, game.title, game);
      this.state = overview;
    }
    this.receivedAt = performance.now();
    this.disconnected = false;
    this.changed();
  }

  watch(fullSnapshot = false): void {
    this.close();
    window.addEventListener("offline", this.networkDown);
    window.addEventListener("online", this.networkUp);
    if (!navigator.onLine) { this.markDisconnected(); return; }
    const path = fullSnapshot ? `/matches/${this.id}/events?tree=patches` : this.path("events", true);
    const stream = new EventSource(`/api${path}`);
    this.updates = stream;
    stream.onmessage = event => {
      if (this.updates !== stream) return;
      try {
        this.update(JSON.parse(event.data) as OnlineMatchView | OnlineMatchPatch);
      } catch {
        this.markDisconnected();
        this.watch(true);
      }
    };
    stream.onerror = () => {
      if (this.updates !== stream) return;
      // EventSource retries interrupted streams. An HTTP error can close it permanently.
      if (stream.readyState === EventSource.CLOSED) this.retry = setTimeout(() => this.watch(), 3000);
      this.markDisconnected();
    };
  }

  private markDisconnected(): void {
    if (this.disconnected) return;
    this.disconnected = true;
    this.changed();
  }

  close(): void {
    clearTimeout(this.retry);
    this.retry = undefined;
    this.updates?.close();
    this.updates = undefined;
    window.removeEventListener("offline", this.networkDown);
    window.removeEventListener("online", this.networkUp);
  }

  private path(action: string, patch = false): string {
    const path = `/matches/${this.id}/${action}`;
    if (!patch) return path;
    const query = new URLSearchParams({ tree: "patches", after: String(this.model.game.size - 1), chat: String(this.state.chatVersion) });
    return `${path}?${query}`;
  }

  private async updateRoom(action: string, body: unknown, patch = false): Promise<void> {
    this.update(await request<OnlineMatchView | OnlineMatchPatch>(this.path(action, patch), body));
  }

  join(seat: number): Promise<void> { return this.updateRoom("join", { seat }); }
  invite(seat: number, name: string): Promise<void> { return this.updateRoom("invite", { seat, name }); }
  release(seat: number): Promise<void> { return this.updateRoom("uninvite", { seat }); }
  cancelWaiting(): Promise<void> { return this.updateRoom("cancel", {}); }
  sendChat(text: string): Promise<void> { return this.updateRoom("chat", { text }, true); }

  async decline(): Promise<void> { await request(this.path("decline"), {}); }

  async leaveSeat(): Promise<boolean> {
    const view = await request<OnlineMatchView | { left: true }>(this.path("leave"), {});
    if ("left" in view) return false;
    this.update(view);
    return true;
  }

  private async mutate(revision: number, action: MatchMutation): Promise<NodeId | undefined> {
    type Reply = MatchUpdate<OnlineMatchView | OnlineMatchPatch>;
    const body = { revision, requestId: requestId(), action };
    const path = this.path("action", true);
    let result: Reply;
    try { result = await request<Reply>(path, body); }
    catch (error) {
      if (!(error instanceof TypeError)) throw error;
      result = await request<Reply>(path, body);
    }
    this.update(result.match);
    return result.node;
  }

  async submit(revision: number, decision: Decision): Promise<void> {
    await this.mutate(revision, { kind: "play", decision });
  }
  async vary(parent: NodeId, decision: Decision): Promise<NodeId> {
    const node = await this.mutate(this.state.revision, { kind: "variation", parent, decision });
    if (node === undefined) throw new Error("The server did not return a variation.");
    return node;
  }
  async rewind(revision: number, target: NodeId): Promise<void> {
    await this.mutate(revision, { kind: "rewind", target });
  }
  async resign(revision: number): Promise<void> {
    await this.mutate(revision, { kind: "resign" });
  }
  async vote(accept: boolean): Promise<void> {
    await this.mutate(this.state.revision, { kind: "vote", accept, proposal: this.state.rewind?.proposal });
  }

  async offerDraw(): Promise<void> {
    await this.mutate(this.state.revision, { kind: "offer-draw" });
  }

  async answerDraw(accept: boolean): Promise<void> {
    await this.mutate(this.state.revision, { kind: "answer-draw", accept });
  }

  async cancelDraw(): Promise<void> {
    await this.mutate(this.state.revision, { kind: "cancel-draw" });
  }
}
