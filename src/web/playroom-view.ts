import { finishLabel, type ActionView } from "../core/move.js";
import type { OpenGame } from "../games/catalog.js";
import { matchExportFormats } from "../match/files.js";
import { ProjectionEditor } from "./board/projection-editor.js";
import type { BoardViewport } from "./board/camera.js";
import type { BoardFrameInput, BoardInfo, BoardPresenter } from "./board/scene.js";
import type { BoardSurface } from "./board/surface.js";
import { updateClocks } from "./clock.js";
import { button, disclosure, element, label } from "./dom.js";
import { boardPresenter } from "./board-presenters.js";
import { GameSummary, seatName } from "./game-summary.js";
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
  readonly control?: BoardFrameInput["control"];
}

function showDisplayPreferences(presenter: BoardPresenter, viewport: BoardViewport, redraw: () => void) {
  const panel = element("display-preferences");
  const fields = presenter.displayChoices?.map(choice => {
    const row = label("label", choice.label, "panel-row");
    const select = document.createElement("select");
    select.append(...choice.options.map(option => new Option(option.label)));
    select.selectedIndex = viewport.display.get(choice) ?? 0;
    select.disabled = choice.options.length === 1;
    select.onchange = () => {
      viewport.display.set(choice, select.selectedIndex);
      redraw();
    };
    row.append(select);
    return row;
  });
  panel.replaceChildren(...(fields?.length ? [disclosure("Display preferences", ...fields)] : []));
}

function updateMode({ online, session: { game, head } }: MatchAccess, viewed: number) {
  const live = viewed === head;
  const mode = live ? "Live" : game.isAncestor(viewed, head) ? "Review" : "Variation";
  element("game-mode").textContent = [online ? "Online" : "Local", mode].join(" · ");
  element<HTMLButtonElement>("live-node").disabled = live;
}

function showTurn(message: string, preview?: HTMLElement) {
  const turn = element("turn-status");
  const content = label("span", message);
  if (preview) content.append(" · ", preview);
  // Preserve scroll and avoid reannouncing the same colors on unrelated updates.
  if (turn.firstElementChild?.isEqualNode(content)) return;
  turn.replaceChildren(content);
  turn.title = turn.textContent;
  turn.scrollTop = 0;
}

export class PlayroomView {
  private readonly history: HistoryPanel;
  private readonly summary = new GameSummary();
  private exportedGame?: OpenGame;
  private renderedBoard?: { game: OpenGame; node: number };
  private readonly projectionEditor: ProjectionEditor;
  private activeBoard?: { info: BoardInfo; viewport: BoardViewport };
  private readonly rewindButtons = document.querySelectorAll<HTMLButtonElement>('[data-match-action="rewind"]');
  private readonly resignButtons = document.querySelectorAll<HTMLButtonElement>('[data-match-action="resign"]');

  constructor(
    private readonly board: BoardSurface,
    private readonly select: (action: number) => void,
    go: (node: number) => void,
    matchActions: { rewind: () => void; resign: () => void },
  ) {
    this.history = new HistoryPanel(go);
    this.projectionEditor = new ProjectionEditor(() => this.refreshBoard());
    for (const button of this.rewindButtons) button.addEventListener("click", matchActions.rewind);
    for (const button of this.resignButtons) button.addEventListener("click", matchActions.resign);
  }

  private refreshBoard(showPreferences = false): void {
    if (!this.activeBoard) return;
    const { info, viewport } = this.activeBoard;
    const presenter = boardPresenter(info, viewport);
    if (showPreferences) {
      showDisplayPreferences(presenter, viewport, () => {
        const previous = this.board.pointName;
        this.refreshBoard();
        if (this.board.pointName !== previous) this.summary.updatePointName(this.board.pointName);
        this.board.invalidate();
      });
    }
    const dimensions = presenter.editableProjection ? info.board.vertices[0].position.length : undefined;
    this.projectionEditor.show(viewport, dimensions);
    this.board.setGame(info, presenter, viewport);
  }

  renderViewLock(locked: boolean): void {
    element("lock-view").setAttribute("aria-pressed", String(locked));
  }

  renderProgress(match: MatchAccess, viewed: number): void {
    const { game } = match.session;
    const position = game.view(viewed);
    this.board.update(position, [], []);
    this.renderedBoard = { game, node: viewed };
    updateMode(match, viewed);
    element("ply-number").textContent = `Ply ${position.ply}`;
    const preview = this.summary.render(match, viewed, position, this.board.pointName);
    showTurn(`Self-play · ${seatName(match, position.actor!)} to move`, preview);
  }

  render({ match, viewed, path, busy, draft, actions, playing, control, viewport, controls }: PlayroomViewState): void {
    const { session, online } = match;
    const { game, head, title } = session;
    const info = game.info;
    const position = game.view(viewed);
    const node = game.describe(viewed);
    const live = viewed === head;
    const winners = position.result?.winners ?? [];
    const outcome = winners.length === 1 ? `${seatName(match, winners[0])} wins`
      : winners.length ? `${winners.length} tied for first` : info.seats.length === 1 ? "No winner" : "Draw";
    const status = position.result
      ? `${position.result.reason} · ${outcome}`
      : position.actor === null ? position.notice ?? "Resolving position"
        : `${seatName(match, position.actor)} to move${position.notice ? " · " + position.notice : ""}`;
    if (this.activeBoard?.viewport !== viewport || this.activeBoard.info !== info) {
      this.activeBoard = { info, viewport };
      this.refreshBoard(true);
    }
    this.renderViewLock(viewport.locked);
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
    const turnPreview = this.summary.render(match, viewed, position, this.board.pointName);
    if (playing) showTurn(`Self-play · ${status}`, turnPreview);
    else if (busy) showTurn("Submitting…");
    else if (live && match.notice) showTurn(match.notice);
    else showTurn([status, actions.hint].filter(Boolean).join(" · "), draft.length ? undefined : turnPreview);
    element("ply-number").textContent = `Ply ${position.ply}`;
    element("move-options").replaceChildren(...actions.options.map(option => button(option.label, () => this.select(option.action))));
    const finish = element<HTMLButtonElement>("finish-move");
    const completion = finishLabel(actions);
    finish.hidden = completion === null;
    finish.textContent = completion;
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
    updateClocks(match, element("workspace"));
  }
}
