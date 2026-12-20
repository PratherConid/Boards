import { describeEngine } from "../ai/settings.js";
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
  private proposal?: number;
  private busy?: RemoteMatch;

  constructor(
    private readonly refresh: () => Promise<void>,
    private readonly signIn: () => void,
    private readonly leave: () => void,
  ) {
    this.requests = new MatchRequestPanel(this.leave, match => this.refreshIfActive(match));
  }

  private async refreshIfActive(match: RemoteMatch): Promise<void> {
    if (this.active === match) await this.refresh();
  }

  private syncButtons(match: RemoteMatch): void {
    const disabled = !match.connected || this.busy === match;
    this.actions.querySelectorAll("button").forEach(button => {
      if (button.dataset.action !== "copy") button.disabled = disabled;
    });
  }

  private async run(match: RemoteMatch, row: Row): Promise<void> {
    if (this.active !== match) return;
    if (row.key !== "copy") {
      if (this.busy === match || !match.connected) return;
      this.busy = match;
      this.syncButtons(match);
    }
    this.notice.textContent = "";
    try { await row.run?.(); }
    catch (error) {
      if (this.active === match) this.notice.textContent = (error as Error).message;
    } finally {
      if (row.key !== "copy" && this.busy === match) {
        this.busy = undefined;
        if (this.active === match) this.syncButtons(match);
      }
    }
  }

  render(match: RemoteMatch | null): void {
    this.invite.sync(match);
    this.requests.show(match);
    const rows = match ? this.describe(match) : [];
    // Ordinary play rarely changes the room controls. Preserve focus and in-flight buttons.
    const same = this.active === match;
    const proposal = match?.view.rewind?.proposal ?? match?.view.draw?.proposal;
    if (same && this.proposal === proposal && this.rows.length === rows.length && rows.every(({ key, text }, i) =>
      this.rows[i].key === key && this.rows[i].text === text)) {
      if (match) this.syncButtons(match);
      return;
    }
    this.proposal = proposal;
    if (!same) this.notice.textContent = "";
    const focus = same && this.actions.querySelector<HTMLElement>(":focus")?.dataset.action;
    this.active = match;
    this.rows = rows;
    this.actions.replaceChildren(...rows.map(row => {
      if (!match || !row.run) return label("p", row.text, row.style);
      const control = button(row.text, () => { void this.run(match, row); }, row.style);
      control.dataset.action = row.key;
      return control;
    }));
    if (match) this.syncButtons(match);
    if (focus) {
      const next = this.actions.querySelector<HTMLElement>(`[data-action="${CSS.escape(focus)}"]`);
      (next ?? element("game-tab-button")).focus({ preventScroll: true });
    }
  }

  private describe(match: RemoteMatch): Row[] {
    const { view } = match;
    const { actions } = view;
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
    if (view.following ? actions.unfollow : actions.follow) {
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
      if (actions.join.includes(seat) || actions.signInToJoin.includes(seat)) {
        action("join-" + seat, `Join as ${slot.label}`, async () => {
          if (actions.signInToJoin.includes(seat)) return this.signIn();
          await match.join(seat);
          await this.refreshIfActive(match);
        }, "primary");
      }
      if (actions.invite.includes(seat)) action("invite-" + seat, `Invite to ${slot.label}`, () => this.invite.open(match, seat));
      if (actions.release.includes(seat)) action("release-" + seat, `Release invitation for ${slot.label}`, () => match.release(seat));
    }
    if (actions.leave) {
      action("leave", view.viewerSeats.length === 1 ? "Leave seat" : "Leave seats", async () => {
        if (!await match.leave("leave") && this.active === match) this.leave();
        await this.refreshIfActive(match);
      });
    }
    if (actions.close) {
      action("close", "Close waiting room", async () => {
        if (window.confirm("Close this waiting room and release its invitations?")) await match.cancelWaiting();
      });
    }
    if (view.request) return rows;
    if (view.rewind) {
      note(`${view.rewind.requestedBy} requested a rewind to position ${view.rewind.target}.`);
      if (actions.withdrawRewind) action("withdraw-rewind", "Withdraw rewind request", () => match.vote(false));
    } else if (view.draw) {
      note(`${view.draw.offeredBy} offered a draw.`);
      if (actions.withdrawDraw) action("withdraw-draw", "Withdraw draw offer", () => match.cancelDraw());
    } else if (actions.offerDraw) {
      action("offer-draw", "Offer draw", () => match.offerDraw());
    }
    return rows;
  }
}
