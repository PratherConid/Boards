import { accountNameLength } from "../match/protocol.js";
import { element } from "./dom.js";
import type { RemoteMatch } from "./network.js";

interface Invitation {
  match: RemoteMatch;
  seat: number;
  sending: boolean;
}

export class InviteDialog {
  private readonly dialog = element<HTMLDialogElement>("invite-dialog");
  private readonly name = element<HTMLInputElement>("invite-name");
  private readonly error = element("invite-error");
  private readonly submit = this.dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  private selection?: Invitation;

  constructor() {
    this.name.maxLength = accountNameLength.max;
    this.dialog.addEventListener("close", () => {
      if (!this.dialog.open) this.selection = undefined;
    });
    element("invite-form").addEventListener("submit", event => {
      event.preventDefault();
      if (this.selection && !this.submit.disabled) void this.send(this.selection);
    });
  }

  open(match: RemoteMatch, seat: number): void {
    this.selection = { match, seat, sending: false };
    element("invite-seat").textContent = `Seat · ${match.view.seats[seat].label}`;
    this.name.value = this.error.textContent = "";
    this.submit.disabled = this.name.readOnly = false;
    this.dialog.showModal();
  }

  sync(match: RemoteMatch | null): void {
    if (!this.selection) return;
    if (match !== this.selection.match || !match.view.actions.invite.includes(this.selection.seat)) {
      this.selection = undefined;
      this.dialog.close();
      return;
    }
    this.submit.disabled = this.selection.sending || !match.connected;
  }

  private async send(selection: Invitation): Promise<void> {
    this.submit.disabled = this.name.readOnly = selection.sending = true;
    this.error.textContent = "";
    try {
      await selection.match.invite(selection.seat, this.name.value.trim());
      if (this.selection === selection) this.dialog.close();
    } catch (error) {
      if (this.selection === selection) this.error.textContent = (error as Error).message;
    } finally {
      if (this.selection === selection) {
        this.name.readOnly = selection.sending = false;
        this.sync(selection.match);
      }
    }
  }
}
