import { describeEngine } from "../ai/settings.js";
import type { AccountView } from "../match/protocol.js";
import { button, element, label } from "./dom.js";
import { serverInfo } from "./inference.js";
import { InviteDialog } from "./invite-dialog.js";
import { MatchRequestPanel } from "./match-request.js";
import type { RemoteMatch } from "./network.js";

interface Row {
  key: string;
  text: string;
  style?: string;
  run?: () => void | Promise<void>;
}

export class OnlinePanel {
  private readonly invite = new InviteDialog();
  private readonly requests: MatchRequestPanel;
  private readonly actions = element("match-actions");
  private readonly notice = element("match-feedback");
  private active: RemoteMatch | null = null;
  private rows: Row[] = [];

  constructor(
    private readonly account: () => AccountView | null,
    private readonly refresh: () => Promise<void>,
    private readonly signIn: () => void,
    private readonly leave: () => void,
  ) {
    this.requests = new MatchRequestPanel(this.leave, match => this.refreshIfActive(match));
  }

  private async refreshIfActive(match: RemoteMatch): Promise<void> {
    if (this.active === match) await this.refresh();
  }

  private async run(match: RemoteMatch, row: Row, control: HTMLButtonElement): Promise<void> {
    if (control.disabled || this.active !== match) return;
    this.notice.textContent = "";
    control.disabled = true;
    try { await row.run?.(); }
    catch (error) {
      if (this.active === match) this.notice.textContent = (error as Error).message;
    } finally {
      control.disabled = false;
    }
  }

  render(match: RemoteMatch | null): void {
    const account = this.account()?.name;
    this.invite.sync(match);
    this.requests.show(match, account);
    const rows = match ? this.describe(match, account) : [];
    // Ordinary play rarely changes the room controls. Preserve focus and in-flight buttons.
    const same = this.active === match;
    if (same && this.rows.length === rows.length && rows.every(({ key, text }, i) =>
      this.rows[i].key === key && this.rows[i].text === text)) return;
    if (!same) this.notice.textContent = "";
    const focus = same && this.actions.querySelector<HTMLElement>(":focus")?.dataset.action;
    this.active = match;
    this.rows = rows;
    this.actions.replaceChildren(...rows.map(row => {
      if (!match || !row.run) return label("p", row.text, row.style);
      const control = button(row.text, () => { void this.run(match, row, control); }, row.style);
      control.dataset.action = row.key;
      return control;
    }));
    if (focus) {
      const next = this.actions.querySelector<HTMLElement>(`[data-action="${CSS.escape(focus)}"]`);
      (next ?? element("game-tab-button")).focus({ preventScroll: true });
    }
  }

  private describe(match: RemoteMatch, account?: string): Row[] {
    const { view } = match;
    const participant = view.viewerSeats.length > 0;
    const host = account === view.owner;
    const rows: Row[] = [{ key: "id", text: `Match ID · ${view.id}`, style: "panel-stat" }];
    const note = (text: string) => rows.push({ key: "note", text, style: "panel-note" });
    const action = (key: string, text: string, run: Row["run"], style?: string) => rows.push({ key, text, run, style });
    if (view.mode === "waiting" && view.randomizeSeats && view.request !== "invitation") {
      note("The host will shuffle seats when everyone joins.");
    }
    action("copy", "Copy match link", async () => {
      const url = new URL(location.href);
      url.searchParams.set("match", match.id);
      if (navigator.clipboard) await navigator.clipboard.writeText(url.href);
      if (this.active === match) this.notice.textContent = navigator.clipboard ? "Match link copied." : url.href;
    });
    if (account && view.listed && view.mode !== "cancelled" && (view.following || (!participant && !host))) {
      action("follow", view.following ? "Unfollow game" : "Follow game", async () => {
        await match.follow(!view.following);
        await this.refreshIfActive(match);
      });
    }
    const { info } = match.session.game;
    for (const [seat, slot] of view.seats.entries()) {
      const assignment = slot.engine ? `AI · ${describeEngine(info.evaluators, slot.engine, serverInfo()?.engines[info.id])}`
        : slot.user ?? (slot.invited ? `Invited ${slot.invited}` : slot.reserved ? "Reserved" : "Open");
      rows.push({ key: "seat-" + seat, text: `${slot.label} · ${assignment}`, style: "panel-stat" });
      if (slot.user || slot.engine || view.mode !== "waiting") continue;
      if (!slot.reserved && (host || (!participant && view.request !== "invitation" && view.listed))) {
        action("join-" + seat, `Join as ${slot.label}`, async () => {
          if (!account) return this.signIn();
          await match.join(seat);
          await this.refreshIfActive(match);
        }, "primary");
      }
      if (host) {
        action("invite-" + seat, `Invite to ${slot.label}`, () => this.invite.open(match, seat));
        if (slot.reserved) action("release-" + seat, `Release invitation for ${slot.label}`, () => match.release(seat));
      }
    }
    if (view.mode === "waiting" && participant) {
      action("leave", view.viewerSeats.length === 1 ? "Leave seat" : "Leave seats", async () => {
        if (!await match.leave("leave") && this.active === match) this.leave();
        await this.refreshIfActive(match);
      });
    }
    if (view.mode === "waiting" && host) {
      action("close", "Close waiting room", async () => {
        if (window.confirm("Close this waiting room and release its invitations?")) await match.cancelWaiting();
      });
    }
    if (view.request || view.mode !== "playing") return rows;
    if (view.rewind) {
      note(`${view.rewind.requestedBy} requested a rewind to position ${view.rewind.target}.`);
      if (view.rewind.requestedBy === account) action("withdraw-rewind", "Withdraw rewind request", () => match.vote(false));
    } else if (view.draw) {
      note(`${view.draw.offeredBy} offered a draw.`);
      if (view.draw.offeredBy === account) action("withdraw-draw", "Withdraw draw offer", () => match.cancelDraw());
    } else if (participant && match.session.game.info.allowAgreedDraw) {
      action("offer-draw", "Offer draw", () => match.offerDraw());
    }
    return rows;
  }
}
