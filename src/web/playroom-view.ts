import type { ActionView } from "../core/move.js";
import type { PositionView } from "../core/rules.js";
import type { OpenGame } from "../games/catalog.js";
import { matchExportFormats } from "../match/files.js";
import { ProjectionEditor } from "./board/projection-editor.js";
import type { BoardViewport } from "./board/camera.js";
import type { BoardInfo, BoardPresenter, BoardView } from "./board/scene.js";
import type { BoardSurface } from "./board/surface.js";
import { updateClocks } from "./clock.js";
import { button, element, label } from "./dom.js";
import { boardPresenter } from "./board-presenters.js";
import { HistoryPanel } from "./history.js";
import type { MatchAccess } from "./match-access.js";
import type { playControls } from "./play-controls.js";

interface PlayroomViewState {
  readonly controls: ReturnType<typeof playControls>;
  readonly viewport: BoardViewport;
  readonly match: MatchAccess;
  readonly viewed: number;
  readonly path: readonly number[];
  readonly busy: boolean;
  readonly playing: boolean;
  readonly draft: readonly number[];
  readonly actions: ActionView;
  readonly control?: BoardView["control"];
}

function updateMode({ online, session: { game, head } }: MatchAccess, viewed: number) {
  const live = viewed === head;
  const mode = live ? "Live" : game.isAncestor(viewed, head) ? "Review" : "Variation";
  element("game-mode").textContent = [online ? "Online" : "Local", mode].join(" · ");
  element<HTMLButtonElement>("live-node").disabled = live;
}

function updateSeat(chip: HTMLElement, index: number, position: PositionView, colors: readonly string[]) {
  const winners = position.result?.winners ?? [];
  chip.classList.toggle("active", position.actor === index);
  chip.classList.toggle("featured", index === (position.actor ?? winners[0] ?? 0));
  chip.classList.toggle("winner", winners.includes(index));
  const color = position.seatColors?.[index] ?? index % colors.length;
  chip.querySelector<HTMLElement>(".seat-dot")!.style.setProperty("--seat-color", colors[color] ?? "transparent");
  const score = chip.querySelector<HTMLElement>(".seat-score");
  if (score && position.scores) {
    score.textContent = String(position.scores[index]);
    score.title = position.result ? "Final score" : "Current score";
    score.setAttribute("aria-label", `${score.title} ${score.textContent}`);
  }
}

function showTurn(message: string) {
  const turn = element("turn-status");
  if (message === turn.textContent) return;
  turn.textContent = turn.title = message;
  turn.scrollTop = 0;
}

export class PlayroomView {
  private readonly history: HistoryPanel;
  private exportedGame?: OpenGame;
  private renderedBoard?: { game: OpenGame; node: number };
  private readonly projectionEditor: ProjectionEditor;
  private activeBoard?: { info: BoardInfo; presenter: BoardPresenter; viewport: BoardViewport };
  private readonly rewindButtons = document.querySelectorAll<HTMLButtonElement>('[data-match-action="rewind"]');
  private readonly resignButtons = document.querySelectorAll<HTMLButtonElement>('[data-match-action="resign"]');

  constructor(
    private readonly board: BoardSurface,
    private readonly select: (action: number) => void,
    go: (node: number) => void,
    matchActions: { rewind: () => void; resign: () => void },
  ) {
    this.history = new HistoryPanel(go);
    this.projectionEditor = new ProjectionEditor(() => {
      if (this.activeBoard) this.board.setGame(this.activeBoard.info, this.activeBoard.presenter, this.activeBoard.viewport);
    });
    for (const button of this.rewindButtons) button.addEventListener("click", matchActions.rewind);
    for (const button of this.resignButtons) button.addEventListener("click", matchActions.resign);
  }

  renderProgress(match: MatchAccess, viewed: number): void {
    const { game } = match.session;
    const { seats, colors } = game.info;
    const position = game.view(viewed);
    this.board.update(position, [], []);
    this.renderedBoard = { game, node: viewed };
    updateMode(match, viewed);
    element("ply-number").textContent = `Ply ${position.ply}`;
    showTurn(`Self-play · ${seats[position.actor!]} to move`);
    element("seats").querySelectorAll<HTMLElement>(".seat-chip")
      .forEach((chip, index) => updateSeat(chip, index, position, colors));
  }

  render({ match, viewed, path, busy, draft, actions, playing, control, viewport, controls }: PlayroomViewState): void {
    const { session, online, names } = match;
    const { game, head, title } = session;
    const info = game.info;
    const position = game.view(viewed);
    const node = game.describe(viewed);
    const live = viewed === head;
    const winners = position.result?.winners ?? [];
    const seatName = (seat: number) => {
      const name = names?.[seat];
      if (!name) return info.seats[seat];
      return names.indexOf(name) === names.lastIndexOf(name) ? name : `${name} · ${info.seats[seat]}`;
    };
    const outcome = winners.length === 1 ? `${seatName(winners[0])} wins`
      : winners.length ? `${winners.length} tied for first` : info.seats.length === 1 ? "No winner" : "Draw";
    const status = position.result
      ? `${position.result.reason} · ${outcome}`
      : position.actor === null ? position.notice ?? "Resolving position"
        : `${seatName(position.actor)} to move${position.notice ? " · " + position.notice : ""}`;
    const presenter = boardPresenter(info.id);
    const dimensions = presenter.editableProjection?.(info.board) ? info.board.vertices[0].position.length : undefined;
    this.activeBoard = { info, presenter, viewport };
    this.projectionEditor.show(viewport, dimensions);
    this.board.setGame(info, presenter, viewport);
    element("lock-view").setAttribute("aria-pressed", String(viewport.locked));
    this.board.setPending(busy || playing);
    if (!busy || this.renderedBoard?.game !== game || this.renderedBoard.node !== viewed) {
      const preview = game.preview(viewed, draft);
      this.board.update(preview ? { ...position, pieces: preview } : position,
        actions.vertices, draft.filter(action => action < info.board.vertices.length), control);
      this.renderedBoard = { game, node: viewed };
    }
    updateMode(match, viewed);
    const titleElement = element("game-title");
    titleElement.textContent = title;
    titleElement.title = title;
    element("turn-status").setAttribute("aria-live", playing ? "off" : "polite");
    const message = playing ? `Self-play · ${status}` : busy ? "Submitting…" : live && match.notice ? match.notice
      : [status, actions.hint].filter(Boolean).join(" · ");
    showTurn(message);
    element("ply-number").textContent = `Ply ${position.ply}`;
    const players = info.seats.map((_, index) => {
      const chip = label("div", "", "seat-chip");
      const occupant = label("span", seatName(index), "seat-name");
      occupant.title = occupant.textContent;
      chip.append(label("span", "", "seat-dot"), occupant);
      if (position.scores) chip.append(label("span", "", "seat-score small-meta"));
      updateSeat(chip, index, position, info.colors);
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
    element<HTMLButtonElement>("cancel-move").disabled = busy || !draft.length;
    element("stop-self-play").hidden = !playing;
    const rewindLabel = live ? "Rewind before your last move" : "Rewind to viewed position";
    for (const button of this.rewindButtons) {
      button.hidden = !online;
      button.disabled = controls.rewindTarget === null;
      if (!online) continue;
      button.setAttribute("aria-label", rewindLabel);
      button.title = rewindLabel;
      if (button.id === "rewind-node") button.textContent = rewindLabel;
    }
    for (const button of this.resignButtons) button.disabled = !controls.canResign;
    const draw = element<HTMLButtonElement>("draw-game");
    draw.hidden = !controls.drawAvailable;
    draw.disabled = !controls.canDraw;
    element("copy-position").hidden = !controls.canCopy;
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
    for (const id of ["first-node", "back-ten", "previous-node"]) {
      element<HTMLButtonElement>(id).disabled = node.parent === null;
    }
    for (const id of ["next-node", "forward-ten", "last-node"]) {
      element<HTMLButtonElement>(id).disabled = !node.children.length;
    }
    this.history.render({ game, path, viewed, head });
    element("history-count").hidden = playing;
    element("history-paused").hidden = !playing;
    element("game-summary").replaceChildren(
      label("p", `Rules · ${info.title}`, "panel-stat"),
      label("p", `Board · ${info.board.vertices.length} ${this.board.pointName}`, "panel-stat"),
      label("p", `Viewing position ${viewed} · Live position ${head}`, "panel-stat"),
      label("p", title, "panel-stat"),
      this.seatRoster(players),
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
}
