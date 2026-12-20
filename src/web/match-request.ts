import type { MatchOverview } from "../match/protocol.js";
import { button, element } from "./dom.js";
import type { RemoteMatch } from "./network.js";

function requestKey(view: MatchOverview): string | undefined {
  if (!view.request) return;
  return `${view.id}/${view.request}/${view.rewind?.proposal ?? view.draw?.proposal ?? view.revision}`;
}

function describe(view: MatchOverview) {
  if (view.request === "rewind" && view.rewind) {
    return { heading: "Rewind requested", offer: `${view.rewind.requestedBy} requested a rewind to position ${view.rewind.target}.` };
  }
  if (view.request === "draw" && view.draw) {
    return { heading: "Draw offered", offer: `${view.draw.offeredBy} offered a draw.` };
  }
  const seats = view.actions.invitation.map(seat => view.seats[seat]);
  return {
    heading: `Invitation from ${view.owner}`,
    offer: view.randomizeSeats
      ? `${seats.length} ${seats.length === 1 ? "seat" : "seats"} · Assigned randomly at start`
      : `Play as ${seats.map(slot => slot.label).join(", ")}`,
  };
}

interface Prompt {
  match: RemoteMatch;
  key: string;
  sending: boolean;
}

export class MatchRequestPanel {
  private prompt?: Prompt;
  private readonly actions = element("request-actions");
  private readonly error = element("request-error");

  constructor(private readonly leave: () => void, private readonly refresh: (match: RemoteMatch) => Promise<void>) {}

  private syncButtons(prompt: Prompt): void {
    if (prompt !== this.prompt) return;
    this.actions.querySelectorAll("button").forEach(control => { control.disabled = prompt.sending || !prompt.match.connected; });
  }

  show(match: RemoteMatch | null): void {
    const key = match && requestKey(match.view);
    if (!match || !key) {
      this.prompt = undefined;
      this.actions.replaceChildren();
      element("match-request").hidden = true;
      return;
    }
    if (this.prompt?.match === match && this.prompt.key === key) return this.syncButtons(this.prompt);
    const prompt: Prompt = { match, key, sending: false };
    this.prompt = prompt;
    const { heading, offer } = describe(match.view);
    element("request-heading").textContent = heading;
    element("request-offer").textContent = offer;
    this.error.textContent = "";
    // Replace the actual targets. A press begun on an old offer and released over
    // its replacement must never accept the new one, even at identical coordinates.
    const accept = button("Accept", () => { void this.answer(prompt, true); }, "primary");
    const decline = button("Decline", () => { void this.answer(prompt, false); });
    accept.id = "accept-request";
    decline.id = "decline-request";
    this.actions.replaceChildren(accept, decline);
    this.syncButtons(prompt);
    element("match-request").hidden = false;
  }

  private async answer(prompt: Prompt, accept: boolean): Promise<void> {
    const { match } = prompt;
    if (this.prompt !== prompt || !match.connected || prompt.sending || requestKey(match.view) !== prompt.key) return;
    prompt.sending = true;
    this.syncButtons(prompt);
    this.error.textContent = "";
    try {
      switch (match.view.request) {
        case "invitation":
          if (accept) await match.accept();
          else if (!await match.leave("decline") && this.prompt === prompt) this.leave();
          break;
        case "rewind": await match.vote(accept); break;
        case "draw": await match.answerDraw(accept); break;
      }
      await this.refresh(match);
    } catch (error) {
      if (this.prompt === prompt) this.error.textContent = (error as Error).message;
    } finally {
      prompt.sending = false;
      this.syncButtons(prompt);
    }
  }
}
