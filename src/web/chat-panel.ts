import type { AccountView } from "../match/protocol.js";
import { element, label } from "./dom.js";
import type { RemoteMatch } from "./network.js";

interface Draft {
  text: string;
  sending: boolean;
}

export class ChatPanel {
  private readonly form = element<HTMLFormElement>("chat-form");
  private readonly field = element<HTMLTextAreaElement>("chat-text");
  private readonly drafts = new Map<string, Draft>();
  private account: AccountView | null = null;
  private active?: { match: RemoteMatch; draft: Draft };
  private rendered?: { id: string; version: number };

  constructor(private readonly report: (message: string) => void) {
    this.form.addEventListener("submit", event => {
      event.preventDefault();
      void this.send();
    });
  }

  private async send(): Promise<void> {
    if (!this.active) return;
    const { match, draft } = this.active;
    const value = this.field.value;
    if (draft.sending || !value.trim()) return;
    draft.sending = true;
    try {
      await match.sendChat(value.trim());
      if (this.active?.draft === draft) {
        if (this.field.value === value) this.field.value = "";
      } else if (draft.text === value) {
        draft.text = "";
      }
    } catch (error) {
      if (this.active?.draft === draft) this.report((error as Error).message);
    } finally {
      draft.sending = false;
    }
  }

  private selectDraft(match: RemoteMatch | null, account: AccountView | null): void {
    if (account !== this.account) {
      this.account = account;
      this.drafts.clear();
    } else if (this.active?.match === match) {
      return;
    } else if (this.active) {
      const { match: previous, draft } = this.active;
      draft.text = this.field.value;
      if (draft.text || draft.sending) this.drafts.set(previous.id, draft);
    }
    this.active = undefined;
    if (match && account) {
      const draft = this.drafts.get(match.id) ?? { text: "", sending: false };
      this.drafts.delete(match.id);
      this.active = { match, draft };
    }
    this.field.value = this.active?.draft.text ?? "";
    this.form.hidden = !this.active;
  }

  render(match: RemoteMatch | null, account: AccountView | null): void {
    this.selectDraft(match, account);
    const chat = element("chat-log");
    const status = element("chat-status");
    if (!match) {
      chat.replaceChildren();
      this.rendered = undefined;
      status.textContent = "Chat is available during online play.";
      return;
    }
    status.textContent = account ? "" : "Log in to send a message.";
    const { view } = match;
    if (this.rendered?.id === match.id && this.rendered.version === view.chatVersion) return;
    this.rendered = { id: match.id, version: view.chatVersion };
    const bottom = chat.scrollHeight - chat.clientHeight - chat.scrollTop < 38;
    chat.replaceChildren(...view.chat.map(message => {
      const row = label("p", "");
      row.append(label("strong", message.by), document.createTextNode(message.text));
      return row;
    }));
    if (bottom) chat.scrollTop = chat.scrollHeight;
  }
}
