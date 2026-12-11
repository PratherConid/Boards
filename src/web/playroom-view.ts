import type { ActionView } from "../core/move.js";
import type { OpenGame } from "../games/catalog.js";
import { matchExportFormats } from "../match/files.js";
import type { BoardSurface } from "./board.js";
import { updateClocks } from "./clock.js";
import { button, element, label } from "./dom.js";
import { renderHistory, updateHistorySelection } from "./history.js";
import type { MatchAccess } from "./match-access.js";

interface PlayroomViewState {
  readonly match: MatchAccess;
  readonly viewed: number;
  readonly exploring: boolean;
  readonly busy: boolean;
  readonly draft: readonly number[];
  readonly actions: ActionView;
}

export class PlayroomView {
  private history?: { game: OpenGame; viewed: number; head: number; size: number };
  private exportedGame?: OpenGame;
  private renderedBoard?: { game: OpenGame; node: number };

  constructor(
    private readonly board: BoardSurface,
    private readonly select: (action: number) => void,
    private readonly go: (node: number) => void,
  ) {}

  render({ match, viewed, exploring, busy, draft, actions }: PlayroomViewState): void {
    const { session, online, names } = match;
    const { game, head, title } = session;
    const info = game.info;
    const position = game.view(viewed);
    const node = game.describe(viewed);
    const live = viewed === head && !exploring;
    const canContinue = game.isDecision(viewed);
    const type = info.boardStyle === "squares" ? "squares" : info.boardStyle === "hexes" ? "cells" : "vertices";
    const winners = position.result?.winners ?? [];
    const outcome = winners.length === 1 ? names?.[winners[0]] || info.seats[winners[0]]
      : winners.length ? `${winners.length} tied for first` : "Draw";
    const status = position.result
      ? `${position.result.reason} · ${outcome}`
      : position.actor === null ? position.notice ?? "Resolving position"
        : `${names?.[position.actor] || info.seats[position.actor]} to move${position.inCheck ? " · Check" : ""}${position.notice ? " · " + position.notice : ""}`;
    this.board.setGame(info);
    this.board.setPending(busy);
    if (!busy || this.renderedBoard?.game !== game || this.renderedBoard.node !== viewed) {
      const preview = game.preview(viewed, draft);
      this.board.update(preview ? { ...position, pieces: preview } : position,
        actions.vertices, draft.filter(action => action < info.board.vertices.length));
      this.renderedBoard = { game, node: viewed };
    }
    element("game-mode").textContent = [online ? "Online" : "Local", exploring ? "Variation" : live ? "Live" : "Review"].join(" · ");
    const titleElement = element("game-title");
    titleElement.textContent = title;
    titleElement.title = title;
    element("turn-status").textContent = busy ? "Submitting…" : live && match.notice ? match.notice
      : [status, actions.hint].filter(Boolean).join(" · ");
    element("ply-number").textContent = `Ply ${position.ply}`;
    const featured = position.actor ?? winners[0] ?? 0;
    const players = info.seats.map((name, index) => {
      const chip = label("div", "", "seat-chip" + (position.actor === index ? " active" : ""));
      chip.classList.toggle("featured", index === featured);
      chip.classList.toggle("winner", winners.includes(index));
      const dot = label("span", "", "seat-dot");
      const color = position.seatColors?.[index] ?? index % info.colors.length;
      dot.style.setProperty("--seat-color", info.colors[color] ?? "transparent");
      const occupant = label("span", names?.[index] || name, "seat-name");
      occupant.title = occupant.textContent;
      chip.append(dot, occupant);
      if (position.scores) {
        const score = label("span", String(position.scores[index]), "small-meta");
        score.title = position.result ? "Final score" : "Current score";
        score.setAttribute("aria-label", `${score.title} ${position.scores[index]}`);
        chip.append(score);
      }
      if (live && session.clock) {
        const clock = label("span", "", "seat-clock");
        clock.dataset.clockSeat = String(index);
        chip.append(clock);
      }
      return chip;
    });
    const seats = element("seats");
    const manySeats = players.length > 4;
    seats.classList.toggle("many-seats", manySeats);
    seats.replaceChildren(...players, ...(manySeats ? [label("span", `${players.length} seats`, "seat-count small-meta")] : []));
    element("move-options").replaceChildren(...actions.options.map(option => button(option.label, () => this.select(option.action))));
    const finish = element<HTMLButtonElement>("finish-move");
    finish.hidden = !actions.canFinish;
    finish.textContent = actions.finishLabel;
    element("cancel-move").hidden = !draft.length;
    element("variation-mode").hidden = exploring || live || !match.canVary() || !canContinue;
    element<HTMLButtonElement>("rewind-node").disabled = !match.canRewind() || !game.isAncestor(viewed, head);
    element<HTMLButtonElement>("resign-game").disabled = !live || !match.canResign();
    const draw = element<HTMLButtonElement>("draw-game");
    draw.hidden = !match.agreeDraw || !info.allowAgreedDraw;
    draw.disabled = !live || position.actor === null;
    element("copy-position").hidden = !canContinue || (live && !online);
    if (this.exportedGame !== game) {
      this.exportedGame = game;
      const formats = matchExportFormats(session);
      element("export-sgf").hidden = !formats.sgf;
      element("export-pgn").hidden = !formats.pgn;
    }
    element<HTMLButtonElement>("previous-node").disabled = node.parent === null;
    element<HTMLButtonElement>("first-node").disabled = node.parent === null;
    element<HTMLButtonElement>("next-node").disabled = !node.children.length;
    element<HTMLButtonElement>("last-node").disabled = !node.children.length;
    element<HTMLButtonElement>("live-node").disabled = live;
    for (const id of ["zoom-in", "zoom-out"]) element<HTMLButtonElement>(id).disabled = info.boardStyle === "squares";
    this.renderHistory(game, viewed, head, node.children);
    element("game-summary").replaceChildren(
      label("p", `Rules · ${info.title}`, "panel-stat"),
      label("p", `Board · ${info.board.vertices.length} ${type}`, "panel-stat"),
      label("p", `Viewing position ${viewed} · Live position ${head}`, "panel-stat"),
      ...(manySeats ? [label("p", title, "panel-stat"), this.seatRoster(players)] : []),
      ...(info.settings ?? []).map(setting => label("p", `${setting.label} · ${setting.value}`, "panel-stat")),
      ...(position.captures ? [label("p", `Captures · ${position.captures.join(" / ")}`, "panel-stat")] : []),
      ...(position.details ?? []).map(detail => label("p", detail, "panel-stat")),
    );
    updateClocks(match, element("workspace"));
  }

  private seatRoster(seats: readonly HTMLElement[]): HTMLElement {
    const roster = label("div", "", "seat-roster");
    roster.setAttribute("role", "group");
    roster.setAttribute("aria-label", "All seats");
    roster.append(...seats.map(seat => seat.cloneNode(true)));
    return roster;
  }

  private renderHistory(game: OpenGame, viewed: number, head: number, continuations: readonly number[]): void {
    const previous = this.history;
    const total = game.size;
    if (previous?.game === game && previous.viewed === viewed && previous.head === head && previous.size === total) return;
    const choices = element<HTMLSelectElement>("branch-select");
    element("branch-choice").hidden = continuations.length < 2;
    if (continuations.length > 1) {
      choices.replaceChildren(new Option("Continuations", ""), ...continuations.map(child =>
        new Option(game.describe(child).label, String(child))));
    }
    this.history = { game, viewed, head, size: total };
    const tree = element("move-tree");
    if (previous?.game === game && previous.size === total) updateHistorySelection(tree, game, viewed, head, previous);
    else {
      renderHistory(tree, game, viewed, head, this.go);
      element("history-count").textContent = `${total} ${total === 1 ? "position" : "positions"}`;
    }
    element("history-note").textContent = continuations.length > 1 ? "Choose a continuation below this position." : "Select a position to review it.";
  }
}
