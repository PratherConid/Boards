import { validMatchId, type AccountView, type MatchDirectory, type OnlineMatchView, type OnlineSetup, type SignInView } from "../match/protocol.js";
import { AccountDialog } from "./account-dialog.js";
import { GameDirectory } from "./game-directory.js";
import type { WorkspaceLayout } from "./layout.js";
import { RemoteMatch } from "./network.js";
import { OnlineClient } from "./online-client.js";
import { OnlinePanel } from "./online-panel.js";
import type { Playroom } from "./playroom.js";

export class OnlineLobby {
  private client = OnlineClient.restore();
  private account: AccountView | null = null;
  private match: RemoteMatch | null = null;
  private activity?: EventSource;
  private readonly directory = new GameDirectory(
    id => this.open(id),
    offset => this.client.request("/archive?offset=" + offset),
  );
  private refreshing?: { account: AccountView; promise: Promise<void> };
  private readonly dialog: AccountDialog;
  private readonly panel: OnlinePanel;
  private pendingLink = new URL(location.href).searchParams.get("match");

  constructor(private readonly playroom: Playroom, private readonly local: () => void, private readonly layout: WorkspaceLayout) {
    this.panel = new OnlinePanel(
      () => this.account, () => this.refresh(),
      () => this.dialog.show(), this.local,
    );
    this.dialog = new AccountDialog({
      onShow: () => layout.cancelOpen(),
      signIn: async (mode, name, password, signal) => {
        const { user, sessionId } = await this.client.request<SignInView>("/" + mode, { name, password }, signal);
        if (signal.aborted) return;
        const target = this.pendingLink ?? this.match?.id;
        this.useAccount(user, sessionId);
        if (target) {
          this.pendingLink = target;
          this.setMatchLocation(target);
        }
        const current = layout.beginOpen();
        await this.refresh();
        if (target && current() && !signal.aborted) await this.open(target, signal);
      },
      signOut: async () => {
        const client = this.client;
        await client.request("/logout", {});
        if (this.client === client) this.useAccount(null);
      },
      openAddress: (text, signal) => this.openAddress(text, signal),
    });
    window.setInterval(() => {
      if (this.account && document.visibilityState === "visible") void this.refresh().catch(() => {});
    }, 15_000);
  }

  get isSignedIn(): boolean { return this.account !== null; }

  async initialize() {
    const current = this.layout.beginOpen();
    let client = this.client;
    try {
      const { user } = await this.client.request<{ user: AccountView | null }>("/me");
      if (this.client !== client) return;
      if (!user && client.signedIn) client = this.client = OnlineClient.select();
      this.account = user;
      this.directory.reset(user);
      this.watchActivity();
      if (user) this.dialog.use(user);
      if (this.account) await this.refresh();
      if (current() && this.client === client && this.pendingLink) await this.open(this.pendingLink);
    } catch (error) {
      if (this.client === client && this.pendingLink) this.playroom.feedback((error as Error).message + " Use Connect to sign in.");
    }
  }

  private useAccount(user: AccountView | null, sessionId?: string): void {
    this.layout.cancelOpen();
    this.client = OnlineClient.select(sessionId);
    this.account = user;
    this.stopActivity();
    this.directory.reset(user);
    this.playroom.clearOnlineViews();
    this.dialog.use(user);
    if (this.match) this.local();
    else this.watchActivity();
  }

  private setMatchLocation(id?: string) {
    const url = new URL(location.href);
    if (id) url.searchParams.set("match", id);
    else url.searchParams.delete("match");
    history.replaceState(null, "", url);
  }

  private stopActivity(): void {
    this.activity?.close();
    this.activity = undefined;
  }

  private watchActivity(): void {
    if (!this.account || this.match || this.activity) return;
    const stream = this.client.events("/activity", update => {
      if (this.activity === stream) this.directory.receive(update);
    });
    this.activity = stream;
    stream.onerror = () => {
      if (stream === this.activity && stream.readyState === EventSource.CLOSED) this.stopActivity();
    };
  }

  closeMatch(keepLink = false): void {
    if (this.match) {
      this.layout.resolveRequest(this.match.id);
      this.match.close();
    }
    this.match = null;
    this.directory.select();
    this.watchActivity();
    this.panel.render(null);
    if (!keepLink) { this.pendingLink = null; this.setMatchLocation(); }
  }

  private install(view: OnlineMatchView): void {
    this.stopActivity();
    this.match?.close();
    const remote = new RemoteMatch(view, this.client, change => {
      if (this.match === remote) {
        this.directory.select(remote.view);
        if (change === "chat") return this.playroom.updateChat();
        this.playroom.update();
        this.panel.render(remote);
        if (!remote.view.request) this.layout.resolveRequest(remote.id);
      }
    }, update => {
      if (this.match !== remote) return;
      this.directory.receive(update);
      if ("id" in update && update.id === remote.id && !update.match && !remote.view.listed) this.local();
    });
    this.match = remote;
    this.directory.select(remote.view);
    this.playroom.open(remote);
    this.panel.render(remote);
    remote.watch();
    this.pendingLink = null;
    this.setMatchLocation(remote.id);
    this.dialog.close();
    this.layout.openBoard(view.request ? view.id : undefined);
  }

  private async open(id: string, signal?: AbortSignal): Promise<void> {
    if (!validMatchId.test(id)) throw new Error("Enter a valid match ID.");
    const current = this.layout.beginOpen();
    if (this.match?.id === id) {
      this.dialog.close();
      this.pendingLink = null;
      this.layout.openBoard(this.match.view.request ? id : undefined);
      return;
    }
    try {
      const view = await this.client.request<OnlineMatchView>(`/matches/${id}`, undefined, signal);
      if (!signal?.aborted && current()) this.install(view);
    } catch (error) {
      if (!signal?.aborted && current()) throw error;
    }
  }

  private async openAddress(text: string, signal: AbortSignal): Promise<void> {
    const open = async (id: string) => {
      try { await this.open(id, signal); }
      catch (error) {
        this.pendingLink = id;
        throw error;
      }
    };
    const id = text.toLowerCase();
    if (validMatchId.test(id)) return open(id);
    let link: URL;
    try { link = new URL(text); } catch { throw new Error("Enter a match ID or a full Boards server URL."); }
    if (!/^https?:$/.test(link.protocol) || link.username || link.password) throw new Error("Enter a Boards HTTP or HTTPS address.");
    const match = link.searchParams.get("match")?.toLowerCase();
    if (match !== undefined && !validMatchId.test(match)) throw new Error("The link has an invalid match ID.");
    if (link.origin === location.origin && match) {
      await open(match);
    } else {
      const address = new URL(link.origin);
      if (match) address.searchParams.set("match", match);
      location.assign(address);
    }
  }

  async create(input: OnlineSetup, signal: AbortSignal): Promise<void> {
    if (!this.account) throw new Error("Log in to start an online match.");
    const current = this.layout.beginOpen();
    const view = await this.client.request<OnlineMatchView>("/matches", input, signal);
    if (!signal.aborted && current()) this.install(view);
    void this.refresh().catch(() => {});
  }

  refresh(): Promise<void> {
    const account = this.account;
    if (!account) return Promise.resolve();
    if (this.refreshing?.account === account) return this.refreshing.promise;
    const apply = this.directory.beginRefresh();
    const pending = this.client.request<MatchDirectory>("/matches").then(async ({ matches, user }) => {
      if (this.account !== account) return;
      if (!user) {
        const id = this.match?.id;
        this.useAccount(null);
        if (id) {
          try { await this.open(id); }
          catch { this.playroom.feedback("Your account session changed. Sign in to reopen the private match."); }
        }
        return;
      }
      this.watchActivity();
      apply(matches);
    }).finally(() => {
      if (this.refreshing?.promise === pending) this.refreshing = undefined;
    });
    this.refreshing = { account, promise: pending };
    return pending;
  }
}
