import type { NodeIndex } from "../core/game-tree.js";
import { mergeChat, patchOverview, type ActivityChange, type ActivityUpdate, type ChatMessage, type MatchMutation, type MatchOverview, type MatchUpdate, type OnlineMatchPatch, type OnlineMatchView } from "../match/protocol.js";
import { MatchSession, type Decision } from "../match/session.js";
import type { LocalAI, OnlineMatchAccess } from "./match-access.js";
import { OnlineRequestError, type OnlineClient } from "./online-client.js";

function requestId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), value => value.toString(16).padStart(2, "0")).join("");
}

export class RemoteMatch implements OnlineMatchAccess {
  readonly online = true;
  readonly localAI: Pick<LocalAI, "checkpoints"> = {};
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

  constructor(
    view: OnlineMatchView, private readonly client: OnlineClient,
    private readonly changed: (change: "match" | "chat") => void,
    private readonly activity: (update: ActivityUpdate) => void,
  ) {
    const { game, ...overview } = view;
    this.state = overview;
    this.model = MatchSession.restore(game);
  }

  get id(): string { return this.state.id; }
  get session(): MatchSession { return this.model; }
  get view(): MatchOverview { return this.state; }
  get pendingRewindTarget(): NodeIndex | undefined { return this.state.rewind?.target; }
  private get assignedSeats() {
    const { mode, randomizeSeats, seats } = this.state;
    return randomizeSeats && (mode === "waiting" || mode === "cancelled") ? undefined : seats;
  }
  get names() { return this.assignedSeats?.map(slot => slot.engine ? slot.label + " AI" : slot.user); }
  get engines() { return this.assignedSeats?.map(slot => slot.engine ?? null); }
  clockTime(): number { return this.state.serverTime + Math.floor(performance.now() - this.receivedAt); }
  get notice(): string | undefined {
    if (this.disconnected) return "Reconnecting…";
    if (this.state.mode === "waiting") return "Waiting for players";
    if (this.state.mode === "cancelled") return "Waiting room closed";
    if (this.state.rewind) return "Rewind vote pending";
    return undefined;
  }
  get resignableSeats(): readonly number[] {
    if (this.state.mode !== "playing" || this.state.rewind || this.disconnected) return [];
    const { resigned } = this.session.game.view(this.session.head);
    return this.state.viewerSeats.filter(seat => !resigned?.includes(seat));
  }
  canPlay(seat: number): boolean { return this.resignableSeats.includes(seat); }
  rewindTarget(viewed: NodeIndex): NodeIndex | null {
    if (!this.resignableSeats.length) return null;
    if (viewed === this.session.head) return this.state.previousMoveTarget;
    return this.session.game.canRewind(this.session.head, viewed) ? viewed : null;
  }
  canVary(): boolean { return this.state.mode === "finished" && this.state.viewerSeats.length > 0 && !this.disconnected; }

  get messages(): readonly ChatMessage[] { return this.state.chat; }
  get canChat(): boolean { return this.client.signedIn; }
  get earlierMessages(): number { return this.state.chatVersion - this.messages.length; }
  async loadEarlier(): Promise<void> {
    const through = this.earlierMessages;
    if (!through) return;
    const page = await this.client.request<ChatMessage[]>(this.path("chat") + "?through=" + through);
    if (this.earlierMessages !== through) return;
    this.state = { ...this.state, chat: [...page, ...this.messages] };
    this.changed("chat");
  }

  update(view: OnlineMatchView | OnlineMatchPatch): void {
    if (view.id !== this.id || view.sequence < this.state.sequence) return;
    if (view.sequence === this.state.sequence && !this.disconnected) return;
    // Every chat append is one room edit. A gap containing only appends leaves
    // the game, controls and open editors intact. Reconnects always resync.
    const chatOnly = !this.disconnected && view.following === this.state.following
      && view.sequence - this.state.sequence === view.chatVersion - this.state.chatVersion;
    if ("kind" in view) {
      const overview = patchOverview(this.state, view);
      const { start, nodes, ...header } = view.game;
      if (!this.model.synchronizeAfter(header, start, nodes)) throw new Error("The match update needs a fresh snapshot.");
      this.state = overview;
    } else {
      const { game, ...overview } = view;
      if (!this.model.synchronize(game)) this.model = MatchSession.restore(game);
      this.state = { ...overview, chat: mergeChat(this.state, overview) };
    }
    this.receivedAt = performance.now();
    this.disconnected = false;
    this.changed(chatOnly ? "chat" : "match");
  }

  watch(fullSnapshot = false): void {
    this.close();
    window.addEventListener("offline", this.networkDown);
    window.addEventListener("online", this.networkUp);
    if (!navigator.onLine) { this.markDisconnected(); return; }
    const stream = this.client.events(this.path("events", !fullSnapshot), update => {
      if (this.updates === stream) this.receiveActivity(update);
    });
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
      this.markDisconnected();
      if (stream.readyState === EventSource.CLOSED) void this.reconnect(stream);
    };
  }

  private async reconnect(stream: EventSource): Promise<void> {
    // EventSource hides the HTTP status. A private invitation may have been
    // revoked offline, in which case retrying this stream would never succeed.
    if (!this.state.listed) {
      try {
        await this.client.request<OnlineMatchView>("/matches/" + this.id);
      } catch (error) {
        if (this.updates === stream && error instanceof OnlineRequestError && error.status === 404) {
          this.activity({ id: this.id, match: null });
          return;
        }
      }
    }
    if (this.updates === stream) this.retry = setTimeout(() => this.watch(), 3000);
  }

  private markDisconnected(): void {
    if (this.disconnected) return;
    this.disconnected = true;
    this.changed("match");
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
    const query = new URLSearchParams({ after: String(this.model.game.size - 1), chat: String(this.state.chatVersion) });
    return `${path}?${query}`;
  }

  private async updateRoom(action: string, body: unknown, patch = false): Promise<void> {
    this.update(await this.client.request<OnlineMatchView | OnlineMatchPatch>(this.path(action, patch), body));
  }

  join(seat: number): Promise<void> { return this.updateRoom("join", { seat }); }
  invite(seat: number, name: string): Promise<void> { return this.updateRoom("invite", { seat, name }); }
  release(seat: number): Promise<void> { return this.updateRoom("uninvite", { seat }); }
  cancelWaiting(): Promise<void> { return this.updateRoom("cancel", {}); }
  sendChat(text: string): Promise<void> { return this.updateRoom("chat", { text }, true); }

  private receiveActivity(update: ActivityUpdate): void {
    if ("id" in update && update.id === this.id) {
      const following = update.match?.following ?? false;
      if (this.state.following !== following) {
        this.state = { ...this.state, following, tracked: !!update.match };
        this.changed("match");
      }
    }
    this.activity(update);
  }

  async follow(following: boolean): Promise<void> {
    this.receiveActivity(await this.client.request<ActivityChange>(this.path("follow"), { following }));
  }

  accept(): Promise<void> { return this.updateRoom("accept", { revision: this.state.revision }); }
  async leave(action: "leave" | "decline"): Promise<boolean> {
    const view = await this.client.request<OnlineMatchView | { left: true }>(this.path(action), { revision: this.state.revision });
    if ("left" in view) return false;
    this.update(view);
    return true;
  }

  private async mutate(revision: number, action: MatchMutation): Promise<NodeIndex | undefined> {
    type Reply = MatchUpdate<OnlineMatchView | OnlineMatchPatch>;
    const body = { revision, requestId: requestId(), action };
    const path = this.path("action", true);
    let result: Reply;
    try { result = await this.client.request<Reply>(path, body); }
    catch (error) {
      if (!(error instanceof TypeError)) throw error;
      result = await this.client.request<Reply>(path, body);
    }
    this.update(result.match);
    return result.node;
  }

  async submit(revision: number, decision: Decision): Promise<void> {
    await this.mutate(revision, { kind: "play", decision });
  }
  async vary(parent: NodeIndex, decision: Decision): Promise<NodeIndex> {
    const node = await this.mutate(this.state.revision, { kind: "variation", parent, decision });
    if (node === undefined) throw new Error("The server did not return a variation.");
    return node;
  }
  rewind(revision: number, target: NodeIndex): Promise<NodeIndex | undefined> {
    return this.mutate(revision, target === this.state.previousMoveTarget ? { kind: "rewind" } : { kind: "rewind", target });
  }
  async resign(revision: number, seat: number): Promise<void> {
    await this.mutate(revision, { kind: "resign", seat });
  }
  async vote(accept: boolean): Promise<void> {
    const rewind = this.state.rewind;
    if (!rewind) throw new Error("There is no pending rewind vote.");
    await this.mutate(this.state.revision, { kind: "vote", accept, proposal: rewind.proposal });
  }

  async offerDraw(): Promise<void> {
    await this.mutate(this.state.revision, { kind: "offer-draw" });
  }

  async answerDraw(accept: boolean): Promise<void> {
    if (!this.state.draw) throw new Error("The draw offer is no longer available.");
    await this.mutate(this.state.revision, { kind: "answer-draw", accept, proposal: this.state.draw.proposal });
  }

  async cancelDraw(): Promise<void> {
    if (!this.state.draw) throw new Error("The draw offer is no longer available.");
    await this.mutate(this.state.revision, { kind: "cancel-draw", proposal: this.state.draw.proposal });
  }
}
