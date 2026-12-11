import type { AccountView } from "../match/protocol.js";
import { button, element, label } from "./dom.js";
import type { RemoteMatch } from "./network.js";

export class OnlinePanel {
  private selectedInvite: { match: RemoteMatch; seat: number } | null = null;
  private active: RemoteMatch | null = null;
  private renderedChat?: { id: string; version: number };
  private sendingChat = false;

  constructor(
    private readonly account: () => AccountView | null,
    private readonly report: (message: string) => void,
    private readonly lobby: () => Promise<void>,
    private readonly signIn: () => void,
    private readonly leave: () => void,
  ) {
    element<HTMLFormElement>("chat-form").addEventListener("submit", event => {
      event.preventDefault();
      const match = this.active;
      if (!match || this.sendingChat) return;
      const field = element<HTMLTextAreaElement>("chat-text");
      const text = field.value.trim();
      if (!text) return;
      this.sendingChat = true;
      void this.run(async () => {
        await match.sendChat(text);
        if (field.value.trim() === text) field.value = "";
      }).finally(() => { this.sendingChat = false; });
    });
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

  private invite(match: RemoteMatch, seat: number): void {
    this.selectedInvite = { match, seat };
    element("invite-seat").textContent = `Seat: ${match.view.seats[seat].label}`;
    element<HTMLInputElement>("invite-name").value = "";
    element("invite-error").textContent = "";
    element<HTMLDialogElement>("invite-dialog").showModal();
  }

  render(match: RemoteMatch | null) {
    const unchanged = this.active === match;
    this.active = match;
    const actions = element("match-actions");
    const previousFocus = document.activeElement;
    const focusedAction = unchanged && previousFocus instanceof HTMLButtonElement && actions.contains(previousFocus)
      ? previousFocus.textContent : null;
    actions.replaceChildren();
    const chat = element("chat-log");
    const form = element("chat-form");
    if (!match) {
      form.hidden = true;
      chat.replaceChildren();
      this.renderedChat = undefined;
      element("chat-status").textContent = "Chat is available during online play.";
      return;
    }
    const { view } = match;
    const account = this.account()?.name;
    const participant = view.viewerSeat !== null;
    const host = account === view.owner;
    actions.append(label("p", `Match ID · ${view.id}`, "panel-stat"));
    if (view.mode === "waiting" && view.randomizeSeats) {
      actions.append(label("p", "The host will shuffle seats when everyone joins.", "panel-note"));
    }
    actions.append(button("Copy match link", () => { void this.run(async () => {
      const url = new URL(location.href);
      url.searchParams.set("match", view.id);
      if (navigator.clipboard) await navigator.clipboard.writeText(url.href);
      else { this.report(url.href); return; }
      this.report("Match link copied.");
    }); }));
    for (const [seat, slot] of view.seats.entries()) {
      const assignment = slot.user ?? (slot.invited ? `Invited ${slot.invited}` : slot.reserved ? "Reserved" : "Open");
      actions.append(label("p", `${slot.label} · ${assignment}`, "panel-stat"));
      if (slot.user || view.mode !== "waiting") continue;
      const invited = !!account && slot.invited === account;
      if (!participant && (view.listed || invited || host) && (!slot.reserved || invited)) {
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
    if (view.mode === "waiting" && participant) actions.append(button("Leave seat", () => { void this.run(async () => {
      if (!await match.leaveSeat()) this.leave();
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
    if (account && view.seats.some(slot => slot.invited === account)) actions.append(button("Decline invitation", () => { void this.run(async () => {
      await match.decline();
      this.leave();
      await this.lobby();
    }); }));
    if (focusedAction) {
      const next = [...actions.querySelectorAll("button")].find(button => button.textContent === focusedAction);
      (next ?? element("game-tab-button")).focus({ preventScroll: true });
    }
    form.hidden = !account;
    element("chat-status").textContent = account ? "" : "Log in to send a message.";
    if (this.renderedChat?.id === match.id && this.renderedChat.version === view.chatVersion) return;
    this.renderedChat = { id: match.id, version: view.chatVersion };
    const bottom = chat.scrollHeight - chat.clientHeight - chat.scrollTop < 38;
    chat.replaceChildren(...view.chat.map(message => {
      const row = label("p", "");
      row.append(label("strong", message.by), document.createTextNode(message.text));
      return row;
    }));
    if (bottom) chat.scrollTop = chat.scrollHeight;
  }
}
