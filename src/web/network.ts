import type { NodeIndex } from "../core/game-tree.js";
import { randomToken } from "../core/id.js";
import type { MatchMutation } from "../match/mutation.js";
import { mergeChat, patchOverview, type ActivityUpdate, type ChatMessage, type MatchOverview, type OnlineMatchPatch, type OnlineMatchView } from "../match/protocol.js";
import { MatchSession, type Decision } from "../match/session.js";
import type { OnlineMatchAccess } from "./match-access.js";
import { OnlineRequestError, type OnlineClient } from "./online-client.js";

export class RemoteMatch implements OnlineMatchAccess {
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
  get connected(): boolean { return !this.disconnected; }
  get resignableSeats(): readonly number[] { return this.connected ? this.state.actions.resign : []; }
  canPlay(): boolean { return this.connected && this.state.yourTurn; }
  rewindTarget(viewed: NodeIndex): NodeIndex | null {
    if (!this.connected || !this.state.actions.rewind) return null;
    if (viewed === this.session.head) return this.state.previousMoveTarget;
    return this.session.game.canRewind(this.session.head, viewed) ? viewed : null;
  }
  canVary(): boolean { return this.connected && this.state.actions.vary; }

  get messages(): readonly ChatMessage[] { return this.state.chat; }
  get canChat(): boolean { return this.state.actions.chat; }
  get earlierMessages(): number { return this.state.chatVersion - this.messages.length; }
  async loadEarlier(): Promise<void> {
    const through = this.earlierMessages;
    if (!through) return;
    const page = await this.client.request("messages", { id: this.id, query: { through } });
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
    const stream = this.client.events("events", { id: this.id, query: fullSnapshot ? undefined : this.cursor }, {
      activity: update => { if (this.updates === stream) this.receiveActivity(update); },
      message: view => { if (this.updates === stream) this.update(view); },
    }, () => {
      if (this.updates !== stream) return;
      this.markDisconnected();
      this.watch(true);
    });
    this.updates = stream;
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
        await this.client.request("view", { id: this.id });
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

  private get cursor() {
    return { after: this.model.game.size - 1, chat: this.state.chatVersion };
  }

  private async updateRoom(pending: Promise<OnlineMatchView | OnlineMatchPatch>): Promise<void> {
    this.update(await pending);
  }

  join(seat: number) { return this.updateRoom(this.client.request("join", { id: this.id, body: { seat } })); }
  invite(seat: number, name: string) {
    return this.updateRoom(this.client.request("invite", { id: this.id, body: { seat, name } }));
  }
  release(seat: number) { return this.updateRoom(this.client.request("uninvite", { id: this.id, body: { seat } })); }
  cancelWaiting() { return this.updateRoom(this.client.request("cancel", { id: this.id })); }
  sendChat(text: string) {
    return this.updateRoom(this.client.request("chat", { id: this.id, body: { text }, query: this.cursor }));
  }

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
    this.receiveActivity(await this.client.request("follow", { id: this.id, body: { following } }));
  }

  accept() {
    return this.updateRoom(this.client.request("accept", { id: this.id, body: { revision: this.state.revision } }));
  }

  async leave(action: "leave" | "decline"): Promise<boolean> {
    const view = action === "leave"
      ? await this.client.request("leave", { id: this.id })
      : await this.client.request("decline", { id: this.id, body: { revision: this.state.revision } });
    if ("left" in view) return false;
    this.update(view);
    return true;
  }

  private async mutate(revision: number, action: MatchMutation): Promise<NodeIndex | undefined> {
    const body = { revision, requestId: randomToken(), action };
    const input = { id: this.id, body, query: this.cursor };
    const result = await this.client.request("action", input).catch(error => {
      if (!(error instanceof TypeError)) throw error;
      return this.client.request("action", input);
    });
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
