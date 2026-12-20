import { accountNameLength, maxPasswordLength, type AccountView } from "../match/protocol.js";
import { element } from "./dom.js";

interface AccountActions {
  onShow(): void;
  signIn(mode: "login" | "register", name: string, password: string, signal: AbortSignal): Promise<void>;
  signOut(): Promise<void>;
  openAddress(address: string, signal: AbortSignal): Promise<void>;
}

/** The account dialog owns form edits. Session changes and game navigation belong to the lobby. */
export class AccountDialog {
  private readonly dialog = element<HTMLDialogElement>("connect-dialog");
  private readonly form = element<HTMLFormElement>("account-form");
  private readonly password = element<HTMLInputElement>("account-password");
  private readonly name = element<HTMLInputElement>("account-name");
  private readonly change = element<HTMLButtonElement>("account-switch");
  private readonly error = element("account-error");
  private user: AccountView | null = null;
  private switching = false;
  private pending?: AbortController;

  constructor(private readonly actions: AccountActions) {
    this.name.maxLength = accountNameLength.max;
    this.password.maxLength = maxPasswordLength;
    element("connect").addEventListener("click", () => this.show());
    this.change.addEventListener("click", () => {
      this.switching = !this.switching;
      this.password.value = "";
      this.error.textContent = "";
      this.render();
      (this.switching ? this.name : this.change).focus();
    });
    this.form.addEventListener("submit", event => {
      event.preventDefault();
      const mode = (event.submitter as HTMLButtonElement | null)?.value === "register" ? "register" : "login";
      void this.run(signal => actions.signIn(mode, this.name.value.trim(), this.password.value, signal));
    });
    element("account-logout").addEventListener("click", () => { void this.run(actions.signOut); });
    element("join-by-id").addEventListener("submit", event => {
      event.preventDefault();
      void this.run(signal => actions.openAddress(element<HTMLInputElement>("match-id").value.trim(), signal));
    });
    this.dialog.addEventListener("close", () => {
      if (this.dialog.open) return;
      this.pending?.abort();
      this.setPending();
      this.password.value = "";
      this.switching = false;
    });
  }

  show(): void {
    this.actions.onShow();
    this.render();
    this.error.textContent = "";
    if (!this.dialog.open) this.dialog.showModal();
  }

  close(): void { this.dialog.close(); }

  use(user: AccountView | null): void {
    this.user = user;
    this.switching = false;
    this.password.value = "";
    this.render();
  }

  private setPending(attempt?: AbortController): void {
    this.pending = attempt;
    const controls = this.dialog.querySelectorAll<HTMLButtonElement | HTMLInputElement>("button:not(.dialog-close), input");
    controls.forEach(control => { control.disabled = !!attempt; });
  }

  private async run(action: (signal: AbortSignal) => Promise<void>): Promise<void> {
    if (this.pending) return;
    const attempt = new AbortController();
    this.setPending(attempt);
    this.error.textContent = "";
    try { await action(attempt.signal); }
    catch (error) {
      if (this.pending === attempt) this.error.textContent = (error as Error).message;
    }
    finally {
      if (this.pending === attempt) this.setPending();
    }
  }

  private render(): void {
    this.form.hidden = !!this.user && !this.switching;
    element("account-active").hidden = !this.user;
    this.change.textContent = this.switching ? "Cancel switch" : "Switch account";
    element("signed-in").textContent = this.user ? `Signed in as ${this.user.name}` : "";
  }
}
