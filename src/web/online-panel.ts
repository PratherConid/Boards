import { describeEngine } from "../ai/evaluators.js";
import type { AccountView } from "../match/protocol.js";
import { button, element, label } from "./dom.js";
import type { RemoteMatch } from "./network.js";

export class OnlinePanel {
  private selectedInvite: { match: RemoteMatch; seat: number } | null = null;
  private active: RemoteMatch | null = null;
  private readonly invitation = element("match-invitation");
  private readonly accept = element<HTMLButtonElement>("accept-invitation");
  private readonly decline = element<HTMLButtonElement>("decline-invitation");

  constructor(
    private readonly account: () => AccountView | null,
    private readonly report: (message: string) => void,
    private readonly lobby: () => Promise<void>,
    private readonly signIn: () => void,
    private readonly leave: () => void,
    private readonly dismissGameDetails: () => void,
  ) {
    this.accept.addEventListener("click", () => { void this.answer(true); });
    this.decline.addEventListener("click", () => { void this.answer(false); });
    element<HTMLFormElement>("invite-form").addEventListener("submit", event => {
      event.preventDefault();
      const selected = this.selectedInvite;
      if (!selected) return;
      const { match, seat } = selected;
      const username = element<HTMLInputElement>("invite-name").value.trim();
      const error = element("invite-error");
      const submit = element<HTMLFormElement>("invite-form").querySelector<HTMLButtonElement>('button[type="submit"]')!;
      submit.disabled = true;
      void match.invite(seat, username).then(() => {
        element<HTMLDialogElement>("invite-dialog").close();
        this.report(`Invited ${username}.`);
      }).catch(failure => {
        error.textContent = (failure as Error).message;
      }).finally(() => { submit.disabled = false; });
    });
  }

  private async run(action: () => Promise<void>): Promise<void> {
    try { await action(); } catch (error) { this.report((error as Error).message); }
  }

  get hasInvitation(): boolean { return !this.invitation.hidden; }

  private async answer(accept: boolean): Promise<void> {
    const match = this.active;
    if (!match || !this.hasInvitation || this.accept.disabled) return;
    const error = element("invitation-error");
    error.textContent = "";
    this.accept.disabled = this.decline.disabled = true;
    try {
      if (accept) await match.accept();
      else await match.decline();
      if (this.active !== match) return;
      if (!accept && !match.view.listed && !match.view.viewerSeats.length) this.leave();
      await this.run(this.lobby);
    } catch (failure) {
      if (this.active === match) error.textContent = (failure as Error).message;
    } finally {
      if (this.active === match) this.accept.disabled = this.decline.disabled = false;
    }
  }

  private renderInvitation(match: RemoteMatch | null, username?: string): void {
    const view = match?.view;
    const seats = username && view?.mode === "waiting" ? view.seats.filter(slot => slot.invited === username) : [];
    const invited = seats.length > 0;
    // The activity stream can withdraw the invitation before the response arrives.
    if (this.hasInvitation && !invited) this.dismissGameDetails();
    if (this.active !== match || invited !== this.hasInvitation) {
      element("invitation-error").textContent = "";
      this.accept.disabled = this.decline.disabled = false;
    }
    this.invitation.hidden = !invited;
    if (!invited || !view) return;
    element("invitation-heading").textContent = `Invitation from ${view.owner}`;
    element("invitation-offer").textContent = view.randomizeSeats
      ? `${seats.length} ${seats.length === 1 ? "seat" : "seats"} · Assigned randomly at start`
      : `Play as ${seats.map(slot => slot.label).join(", ")}`;
  }

  private invite(match: RemoteMatch, seat: number): void {
    this.selectedInvite = { match, seat };
    element("invite-seat").textContent = `Seat: ${match.view.seats[seat].label}`;
    element<HTMLInputElement>("invite-name").value = "";
    element("invite-error").textContent = "";
    element<HTMLDialogElement>("invite-dialog").showModal();
  }

  render(match: RemoteMatch | null) {
    const unchanged = this.active === match;
    const account = this.account()?.name;
    this.renderInvitation(match, account);
    this.active = match;
    const actions = element("match-actions");
    const previousFocus = document.activeElement;
    const focusedAction = unchanged && previousFocus instanceof HTMLButtonElement && actions.contains(previousFocus)
      ? previousFocus.textContent : null;
    actions.replaceChildren();
    if (!match) return;
    const { view } = match;
    const participant = view.viewerSeats.length > 0;
    const host = account === view.owner;
    actions.append(label("p", `Match ID · ${view.id}`, "panel-stat"));
    if (view.mode === "waiting" && view.randomizeSeats && !this.hasInvitation) {
      actions.append(label("p", "The host will shuffle seats when everyone joins.", "panel-note"));
    }
    actions.append(button("Copy match link", () => { void this.run(async () => {
      const url = new URL(location.href);
      url.searchParams.set("match", view.id);
      if (navigator.clipboard) await navigator.clipboard.writeText(url.href);
      else { this.report(url.href); return; }
      this.report("Match link copied.");
    }); }));
    if (account && view.listed && view.mode !== "cancelled" && (view.following || (!participant && !host))) {
      actions.append(button(view.following ? "Unfollow game" : "Follow game", () => { void this.run(async () => {
        await match.follow(!view.following);
        await this.lobby();
      }); }));
    }
    for (const [seat, slot] of view.seats.entries()) {
      const assignment = slot.engine ? `AI · ${describeEngine(match.session.game.info.evaluators, slot.engine)}` : slot.user ?? (slot.invited ? `Invited ${slot.invited}` : slot.reserved ? "Reserved" : "Open");
      actions.append(label("p", `${slot.label} · ${assignment}`, "panel-stat"));
      if (slot.user || slot.engine || view.mode !== "waiting") continue;
      if (!slot.reserved && (host || (!participant && !this.hasInvitation && view.listed))) {
        actions.append(button(`Join as ${slot.label}`, () => { void this.run(async () => {
          if (!account) { this.signIn(); return; }
          await match.join(seat);
          await this.lobby();
        }); }, "primary"));
      }
      if (host) {
        actions.append(button(`Invite to ${slot.label}`, () => this.invite(match, seat)));
        if (slot.reserved) actions.append(button(`Release invitation for ${slot.label}`, () => { void this.run(async () => {
          await match.release(seat);
          await this.lobby();
        }); }));
      }
    }
    if (view.mode === "waiting" && participant) actions.append(button(view.viewerSeats.length === 1 ? "Leave seat" : "Leave seats", () => { void this.run(async () => {
      if (!await match.leaveSeats() && this.active === match) this.leave();
      await this.lobby();
    }); }));
    if (view.mode === "waiting" && host) actions.append(button("Close waiting room", () => { void this.run(async () => {
      if (!window.confirm("Close this waiting room and release its invitations?")) return;
      await match.cancelWaiting();
      await this.lobby();
    }); }));
    if (view.rewind) {
      actions.append(label("p", `${view.rewind.requestedBy} requested a rewind to position ${view.rewind.target}.`, "panel-note"));
      if (view.rewind.requestedBy === account) actions.append(button("Withdraw rewind request", () => { void this.run(() => match.vote(false)); }));
      if (account && view.rewind.waitingFor.includes(account)) {
        actions.append(button("Accept rewind", () => { void this.run(() => match.vote(true)); }, "primary"));
        actions.append(button("Decline rewind", () => { void this.run(() => match.vote(false)); }));
      }
    }
    if (view.mode === "playing" && match.session.game.info.allowAgreedDraw) {
      if (view.draw) {
        actions.append(label("p", `${view.draw.offeredBy} offered a draw.`, "panel-note"));
        if (participant && !view.rewind) {
          if (view.draw.offeredBy === account) actions.append(button("Withdraw draw offer", () => { void this.run(() => match.cancelDraw()); }));
          else {
            actions.append(button("Accept draw", () => { void this.run(() => match.answerDraw(true)); }, "primary"));
            actions.append(button("Decline draw", () => { void this.run(() => match.answerDraw(false)); }));
          }
        }
      } else if (participant && !view.rewind) {
        actions.append(button("Offer draw", () => { void this.run(() => match.offerDraw()); }));
      }
    }
    if (focusedAction) {
      const next = [...actions.querySelectorAll("button")].find(button => button.textContent === focusedAction);
      (next ?? element("game-tab-button")).focus({ preventScroll: true });
    }
  }
}
