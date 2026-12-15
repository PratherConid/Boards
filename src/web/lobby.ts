import { validMatchId, type AccountView, type MatchDirectory, type OnlineMatchView, type OnlineSetup, type SignInView } from "../match/protocol.js";
import { element } from "./dom.js";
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
    id => { void this.run(() => this.open(id)); },
    offset => this.client.request("/archive?offset=" + offset),
  );
  private refreshing?: { account: AccountView; promise: Promise<void> };
  private readonly dialog = element<HTMLDialogElement>("connect-dialog");
  private readonly panel: OnlinePanel;
  private pendingLink = new URL(location.href).searchParams.get("match");
  private opening = 0;
  private accountVersion = 0;
  private changingAccount = false;
  private switchingAccount = false;

  constructor(private readonly playroom: Playroom, private readonly local: () => void, private readonly layout: WorkspaceLayout) {
    this.panel = new OnlinePanel(
      () => this.account, text => this.playroom.feedback(text), () => this.refresh(),
      () => this.show(), this.local, layout.dismissGameDetails,
    );
    element("connect").addEventListener("click", () => this.show());
    element("account-switch").addEventListener("click", () => {
      this.switchingAccount = !this.switchingAccount;
      element("account-error").textContent = "";
      this.render();
      (this.switchingAccount ? element<HTMLInputElement>("account-name") : element("account-switch")).focus();
    });
    element<HTMLFormElement>("join-by-id").addEventListener("submit", event => {
      event.preventDefault();
      void this.run(() => this.openAddress(element<HTMLInputElement>("match-id").value.trim()));
    });
    element<HTMLFormElement>("account-form").addEventListener("submit", event => {
      event.preventDefault();
      const mode = (event.submitter as HTMLButtonElement | null)?.value === "register" ? "register" : "login";
      const password = element<HTMLInputElement>("account-password");
      void this.changeAccount(async () => {
        const { user, sessionId } = await this.client.request<SignInView>(`/${mode}`, {
          name: element<HTMLInputElement>("account-name").value.trim(), password: password.value,
        });
        password.value = "";
        const target = this.pendingLink ?? this.match?.id;
        this.useAccount(user, sessionId);
        if (target) {
          this.pendingLink = target;
          this.setMatchLocation(target);
        }
        await this.refresh();
        if (target) await this.open(target);
      });
    });
    element("account-logout").addEventListener("click", () => { void this.changeAccount(async () => {
      await this.client.request("/logout", {});
      this.useAccount(null);
    }); });
    window.setInterval(() => {
      if (this.account && document.visibilityState === "visible") void this.refresh().catch(() => {});
    }, 15_000);
  }

  get isSignedIn(): boolean { return this.account !== null; }

  async initialize() {
    const version = this.accountVersion;
    try {
      const { user } = await this.client.request<{ user: AccountView | null }>("/me");
      if (version !== this.accountVersion) return;
      if (!user) this.client = OnlineClient.select();
      this.account = user;
      this.directory.reset(user);
      this.watchActivity();
      this.render();
      if (this.account) await this.refresh();
      if (version === this.accountVersion && this.pendingLink) await this.open(this.pendingLink);
    } catch (error) {
      if (version === this.accountVersion && this.pendingLink) this.playroom.feedback((error as Error).message + " Use Connect to sign in.");
    }
  }

  private useAccount(user: AccountView | null, sessionId?: string): void {
    this.client = OnlineClient.select(sessionId);
    this.accountVersion++;
    this.account = user;
    this.stopActivity();
    this.directory.reset(user);
    this.playroom.clearChatDrafts();
    this.switchingAccount = false;
    if (this.match) this.local();
    else {
      this.opening++;
      this.watchActivity();
      this.render();
    }
  }

  private async changeAccount(action: () => Promise<void>): Promise<void> {
    if (this.changingAccount) return;
    this.changingAccount = true;
    const buttons = this.dialog.querySelectorAll<HTMLButtonElement>("#account-form button[type=submit], #account-logout, #account-switch");
    buttons.forEach(button => { button.disabled = true; });
    try { await this.run(action); }
    finally {
      this.changingAccount = false;
      buttons.forEach(button => { button.disabled = false; });
    }
  }

  show(): void {
    this.render();
    element("account-error").textContent = "";
    if (!this.dialog.open) this.dialog.showModal();
    if (this.account) void this.run(() => this.refresh());
  }

  private async run(action: () => unknown | Promise<unknown>): Promise<void> {
    try {
      element("account-error").textContent = "";
      await action();
    } catch (error) {
      const message = (error as Error).message;
      if (this.dialog.open) element("account-error").textContent = message;
      else this.playroom.feedback(message);
    }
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
    this.opening++;
    this.match?.close();
    this.match = null;
    this.directory.select();
    this.watchActivity();
    this.panel.render(null);
    if (!keepLink) { this.pendingLink = null; this.setMatchLocation(); }
    this.render();
  }

  private install(view: OnlineMatchView): void {
    this.stopActivity();
    this.match?.close();
    const remote = new RemoteMatch(view, this.client, () => {
      if (this.match === remote) {
        this.directory.select(remote.view);
        this.playroom.update();
        this.panel.render(remote);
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
    if (this.panel.hasInvitation) this.layout.showGameDetails();
    else this.layout.closeGames();
    this.render();
  }

  async open(id: string): Promise<void> {
    if (!validMatchId.test(id)) throw new Error("Enter a valid match ID.");
    const sequence = ++this.opening;
    const view = await this.client.request<OnlineMatchView>(`/matches/${id}`);
    if (sequence === this.opening) this.install(view);
  }

  private async openAddress(text: string): Promise<void> {
    const id = text.toLowerCase();
    if (validMatchId.test(id)) {
      this.pendingLink = id;
      await this.open(id);
      return;
    }
    let link: URL;
    try { link = new URL(text); } catch { throw new Error("Enter a match ID or a full Boards server URL."); }
    if (!/^https?:$/.test(link.protocol) || link.username || link.password) throw new Error("Enter a Boards HTTP or HTTPS address.");
    const match = link.searchParams.get("match")?.toLowerCase();
    if (match !== undefined && !validMatchId.test(match)) throw new Error("The link has an invalid match ID.");
    if (link.origin === location.origin && match) {
      this.pendingLink = match;
      await this.open(match);
    } else {
      const address = new URL(link.origin);
      if (match) address.searchParams.set("match", match);
      location.assign(address);
    }
  }

  async create(input: OnlineSetup): Promise<void> {
    if (!this.account) throw new Error("Log in to start an online match.");
    const sequence = ++this.opening;
    const view = await this.client.request<OnlineMatchView>("/matches", input);
    if (sequence === this.opening) this.install(view);
    void this.refresh().catch(() => {});
  }

  refresh(): Promise<void> {
    const account = this.account;
    if (!account) return Promise.resolve();
    if (this.refreshing?.account === account) return this.refreshing.promise;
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
      this.directory.discover(matches);
    }).finally(() => {
      if (this.refreshing?.promise === pending) this.refreshing = undefined;
    });
    this.refreshing = { account, promise: pending };
    return pending;
  }

  private render(): void {
    const signedIn = this.account !== null;
    element("account-form").hidden = signedIn && !this.switchingAccount;
    element("account-active").hidden = !signedIn;
    element("account-switch").textContent = this.switchingAccount ? "Cancel switch" : "Switch account";
    element("online-section").hidden = !signedIn;
    element("signed-in").textContent = this.account ? `Signed in as ${this.account.name}` : "";
  }
}
