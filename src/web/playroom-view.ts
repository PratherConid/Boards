import type { ActionView } from "../core/move.js";
import type { OpenGame } from "../games/catalog.js";
import { matchExportFormats } from "../match/files.js";
import { ProjectionEditor } from "./board/projection-editor.js";
import type { BoardInfo, BoardPresenter } from "./board/scene.js";
import type { BoardSurface } from "./board/surface.js";
import { updateClocks } from "./clock.js";
import { button, element, label } from "./dom.js";
import { boardPresenter } from "./board-presenters.js";
import { renderHistory, updateHistorySelection } from "./history.js";
import type { MatchAccess } from "./match-access.js";

interface PlayroomViewState {
  readonly match: MatchAccess;
  readonly viewed: number;
  readonly path: readonly number[];
  readonly busy: boolean;
  readonly draft: readonly number[];
  readonly actions: ActionView;
}

export class PlayroomView {
  private history?: { game: OpenGame; viewed: number; head: number; path: readonly number[] };
  private exportedGame?: OpenGame;
  private renderedBoard?: { game: OpenGame; node: number };
  private readonly projectionEditor: ProjectionEditor;
  private activeBoard?: { info: BoardInfo; presenter: BoardPresenter };
  private readonly rewindButtons = document.querySelectorAll<HTMLButtonElement>('[data-match-action="rewind"]');
  private readonly resignButtons = document.querySelectorAll<HTMLButtonElement>('[data-match-action="resign"]');

  constructor(
    private readonly board: BoardSurface,
    private readonly select: (action: number) => void,
    private readonly go: (node: number) => void,
    matchActions: { rewind: () => void; resign: () => void },
  ) {
    this.projectionEditor = new ProjectionEditor(matrix => {
      if (this.activeBoard) this.board.setGame(this.activeBoard.info, this.activeBoard.presenter, matrix);
    });
    for (const button of this.rewindButtons) button.addEventListener("click", matchActions.rewind);
    for (const button of this.resignButtons) button.addEventListener("click", matchActions.resign);
  }

  render({ match, viewed, path, busy, draft, actions }: PlayroomViewState): void {
    const { session, online, names } = match;
    const { game, head, title } = session;
    const info = game.info;
    const position = game.view(viewed);
    const node = game.describe(viewed);
    const live = viewed === head;
    const earlierOnLiveLine = game.isAncestor(viewed, head);
    const canContinue = game.isDecision(viewed);
    const winners = position.result?.winners ?? [];
    const seatName = (seat: number) => {
      const name = names?.[seat];
      if (!name) return info.seats[seat];
      return names.indexOf(name) === names.lastIndexOf(name) ? name : `${name} · ${info.seats[seat]}`;
    };
    const outcome = winners.length === 1 ? seatName(winners[0])
      : winners.length ? `${winners.length} tied for first` : "Draw";
    const status = position.result
      ? `${position.result.reason} · ${outcome}`
      : position.actor === null ? position.notice ?? "Resolving position"
        : `${seatName(position.actor)} to move${position.notice ? " · " + position.notice : ""}`;
    const presenter = boardPresenter(info.id);
    const dimensions = presenter.editableProjection ? info.board.vertices[0].position.length : undefined;
    this.activeBoard = { info, presenter };
    this.board.setGame(info, presenter, this.projectionEditor.show(match.id, dimensions));
    this.board.setPending(busy);
    if (!busy || this.renderedBoard?.game !== game || this.renderedBoard.node !== viewed) {
      const preview = game.preview(viewed, draft);
      this.board.update(preview ? { ...position, pieces: preview } : position,
        actions.vertices, draft.filter(action => action < info.board.vertices.length));
      this.renderedBoard = { game, node: viewed };
    }
    element("game-mode").textContent = [online ? "Online" : "Local", live ? "Live" : earlierOnLiveLine ? "Review" : "Variation"].join(" · ");
    const titleElement = element("game-title");
    titleElement.textContent = title;
    titleElement.title = title;
    element("turn-status").textContent = busy ? "Submitting…" : live && match.notice ? match.notice
      : [status, actions.hint].filter(Boolean).join(" · ");
    element("ply-number").textContent = `Ply ${position.ply}`;
    const featured = position.actor ?? winners[0] ?? 0;
    const players = info.seats.map((_, index) => {
      const chip = label("div", "", "seat-chip" + (position.actor === index ? " active" : ""));
      chip.classList.toggle("featured", index === featured);
      chip.classList.toggle("winner", winners.includes(index));
      const dot = label("span", "", "seat-dot");
      const color = position.seatColors?.[index] ?? index % info.colors.length;
      dot.style.setProperty("--seat-color", info.colors[color] ?? "transparent");
      const occupant = label("span", seatName(index), "seat-name");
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
    const rewindTarget = match.rewindTarget(viewed);
    const rewindLabel = live && online ? "Rewind before your last move" : "Rewind to viewed position";
    for (const button of this.rewindButtons) {
      button.disabled = busy || rewindTarget === null;
      button.setAttribute("aria-label", rewindLabel);
      button.title = rewindLabel;
      if (button.id === "rewind-node") button.textContent = rewindLabel;
    }
    const canResign = live && !busy && match.resignableSeats.length > 0;
    for (const button of this.resignButtons) button.disabled = !canResign;
    const draw = element<HTMLButtonElement>("draw-game");
    draw.hidden = !match.agreeDraw || !info.allowAgreedDraw;
    draw.disabled = !live || position.actor === null;
    element("copy-position").hidden = !canContinue || (live && !online);
    if (this.exportedGame !== game) {
      this.exportedGame = game;
      const exports = matchExportFormats(session).map(({ extension, label }) => {
        const control = document.createElement("button");
        control.type = "button";
        control.id = `export-${extension}`;
        control.dataset.exportFormat = extension;
        control.textContent = label;
        return control;
      });
      element("game-exports").replaceChildren(...exports);
    }
    element<HTMLButtonElement>("previous-node").disabled = node.parent === null;
    element<HTMLButtonElement>("first-node").disabled = node.parent === null;
    element<HTMLButtonElement>("next-node").disabled = !node.children.length;
    element<HTMLButtonElement>("last-node").disabled = !node.children.length;
    element<HTMLButtonElement>("live-node").disabled = live;
    this.renderHistory(game, path, viewed, head, node.children);
    element("game-summary").replaceChildren(
      label("p", `Rules · ${info.title}`, "panel-stat"),
      label("p", `Board · ${info.board.vertices.length} ${this.board.pointName}`, "panel-stat"),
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

  private renderHistory(game: OpenGame, path: readonly number[], viewed: number, head: number, continuations: readonly number[]): void {
    const previous = this.history;
    const samePath = previous?.game === game && previous.path === path;
    if (samePath && previous.viewed === viewed && previous.head === head) return;
    const choices = element<HTMLSelectElement>("branch-select");
    element("branch-choice").hidden = continuations.length < 2;
    if (continuations.length > 1) {
      choices.replaceChildren(new Option("Continuations", ""), ...continuations.map(child =>
        new Option(game.describe(child).label, String(child))));
    }
    this.history = { game, viewed, head, path };
    const tree = element("move-tree");
    if (samePath) updateHistorySelection(tree, viewed, head, previous);
    else {
      renderHistory(tree, game, path, viewed, head, this.go);
      element("history-count").textContent = `${path.length} ${path.length === 1 ? "position" : "positions"} on line`;
    }
  }
}
