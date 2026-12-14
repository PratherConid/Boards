import { element, label } from "./dom.js";
import type { MatchChat } from "./match-access.js";

interface Draft {
  text: string;
  sending: boolean;
}

export class ChatPanel {
  private readonly form = element<HTMLFormElement>("chat-form");
  private readonly field = element<HTMLTextAreaElement>("chat-text");
  private readonly older = element<HTMLButtonElement>("chat-earlier");
  private readonly log = element("chat-log");
  private readonly drafts = new Map<string, Draft>();
  private active?: { match: MatchChat; draft: Draft };
  private rendered?: { match: MatchChat; first: number; end: number };

  constructor(private readonly report: (message: string) => void) {
    this.form.addEventListener("submit", event => {
      event.preventDefault();
      void this.send();
    });
    this.older.addEventListener("click", () => { void this.loadEarlier(); });
    element("chat-tab-button").addEventListener("click", () => { this.log.scrollTop = this.log.scrollHeight; });
  }

  clearDrafts(): void {
    this.active = undefined;
    this.drafts.clear();
    this.field.value = "";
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
        this.render(this.active.match);
      } else if (draft.text === value) {
        draft.text = "";
      }
    } catch (error) {
      if (this.active?.draft === draft) this.report((error as Error).message);
    } finally {
      draft.sending = false;
    }
  }

  private async loadEarlier(): Promise<void> {
    const match = this.rendered?.match;
    if (!match?.loadEarlier) return;
    this.older.disabled = true;
    try { await match.loadEarlier(); }
    catch (error) { if (this.rendered?.match === match) this.report((error as Error).message); }
    finally { this.older.disabled = false; }
  }

  private selectDraft(match: MatchChat): void {
    if (this.active?.match === match) return;
    if (this.active) {
      const { match: previous, draft } = this.active;
      draft.text = this.field.value;
      if (draft.text || draft.sending) this.drafts.set(previous.id, draft);
    }
    this.active = undefined;
    if (match.canChat) {
      const draft = this.drafts.get(match.id) ?? { text: "", sending: false };
      this.drafts.delete(match.id);
      this.active = { match, draft };
    }
    this.field.value = this.active?.draft.text ?? "";
    this.form.hidden = !this.active;
  }

  render(match: MatchChat): void {
    this.selectDraft(match);
    element("chat-status").textContent = match.canChat ? "" : "Log in to send a message.";
    const first = match.earlierMessages, end = first + match.messages.length;
    const previous = this.rendered;
    const same = previous?.match === match;
    if (same && first === previous.first && end === previous.end) return;
    this.older.hidden = first === 0;
    this.rendered = { match, first, end };
    const log = this.log, height = log.scrollHeight;
    const bottom = height - log.clientHeight - log.scrollTop < 38;
    const rows = (from: number, to: number) => match.messages.slice(from - first, to - first).map(message => {
      const row = label("p", "");
      row.append(label("strong", message.by), document.createTextNode(message.text));
      return row;
    });
    if (!same || first > previous.first || end < previous.end) {
      log.replaceChildren(...rows(first, end));
      log.scrollTop = log.scrollHeight;
      return;
    }
    if (first < previous.first) {
      const top = log.scrollTop;
      log.prepend(...rows(first, previous.first));
      log.scrollTop = top + log.scrollHeight - height;
    }
    if (end > previous.end) {
      log.append(...rows(previous.end, end));
      if (bottom) log.scrollTop = log.scrollHeight;
    }
  }
}
