import { prepareGame, type GameConfig, type OpenGame } from "../games/catalog.js";
import type { TimeControl } from "../match/clock.js";
import { onlineRestriction } from "../match/game-modes.js";
import { maxMatchTitleLength } from "../match/protocol.js";
import { BoardSurface } from "./board/surface.js";
import { element } from "./dom.js";
import { boardPresenter } from "./board-presenters.js";
import { setting, type GameSetup, type SetupChanged } from "./setup/fields.js";
import { gameSetups } from "./setup-registry.js";

export interface SetupRequest {
  readonly config: GameConfig;
  readonly title: string;
  readonly mode: "local" | "online";
  readonly seat: number | null;
  readonly randomizeSeats?: boolean;
  readonly listed: boolean;
  readonly clock?: TimeControl;
}

export function installSetup(create: (request: SetupRequest) => Promise<void> | void) {
  const dialog = element<HTMLDialogElement>("setup-dialog");
  const form = element<HTMLFormElement>("setup-form");
  const game = element<HTMLSelectElement>("setup-game");
  const titleField = element<HTMLInputElement>("setup-title");
  titleField.maxLength = maxMatchTitleLength;
  const mode = element<HTMLSelectElement>("setup-mode");
  const online = mode.querySelector<HTMLOptionElement>('option[value="online"]')!;
  const selectSeat = element<HTMLSelectElement>("setup-seat");
  const randomized = element<HTMLInputElement>("setup-random-seats");
  const error = element("setup-error");
  const submit = element<HTMLButtonElement>("setup-submit");
  const holder = element("setup-preview-holder");
  const preview = new BoardSurface(element("setup-preview-board"));
  const setups = new Map<string, GameSetup>();
  let onlineAvailable = false;
  let started = false;
  let submitting = false;
  let prepared: Pick<SetupRequest, "config" | "title"> | undefined;
  let awaitingChange = false;
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cached: { key: string; definition: ReturnType<typeof prepareGame> } | undefined;

  function open(config: GameConfig): ReturnType<typeof prepareGame> {
    const key = JSON.stringify(config);
    if (cached?.key !== key) cached = { key, definition: prepareGame(config) };
    return cached.definition;
  }

  function showPreview(start: OpenGame, detail?: string): void {
    const info = start.info;
    preview.setGame(info, boardPresenter(info.id));
    const summary = `${info.board.vertices.length} ${preview.pointName} · ${info.seats.length} seats${detail ? ` · ${detail}` : ""}`;
    holder.hidden = false;
    holder.setAttribute("aria-label", `${info.title} board preview with ${summary}`);
    preview.update(start.view(0), [], []);
    element("setup-preview").textContent = summary;
    const previous = selectSeat.value;
    const seats = randomized.checked ? [new Option("Player", "0")]
      : info.seats.map((name, seat) => new Option(name, String(seat)));
    selectSeat.replaceChildren(...seats, new Option("Spectator", "spectator"));
    if (previous === "spectator" || (previous && Number(previous) < seats.length)) selectSeat.value = previous;
  }

  function invalidate(): number {
    clearTimeout(timer);
    prepared = undefined;
    submit.disabled = true;
    return ++generation;
  }

  async function update(request: number) {
    const setup = setups.get(game.value)!;
    for (const item of setups.values()) {
      if (item.fields) item.fields.hidden = item.fields.disabled = item !== setup;
    }
    online.disabled = !onlineAvailable || Boolean(onlineRestriction(game.value));
    if (online.disabled && mode.value === "online") mode.value = "local";
    element("setup-online").hidden = mode.value !== "online";
    try {
      const { config, title, previewDetail } = await setup.read();
      if (request !== generation) return;
      const start = open(config);
      showPreview(start.game, previewDetail);
      error.textContent = "";
      prepared = { config: start.config, title: title || start.game.info.title };
      submit.disabled = submitting;
    } catch (failure) {
      if (request !== generation) return;
      holder.hidden = true;
      element("setup-preview").textContent = "";
      error.textContent = (failure as Error).message;
    }
  }

  const refresh: SetupChanged = (delayMs = 0) => {
    awaitingChange = false;
    const request = invalidate();
    if (delayMs) timer = setTimeout(() => { void update(request); }, delayMs);
    else void update(request);
  };
  const fieldsHost = element("setup-game-fields");
  for (const [id, entry] of Object.entries(gameSetups)) {
    game.append(new Option(entry.title, id));
    setups.set(id, entry.install(fieldsHost, refresh));
  }
  fieldsHost.addEventListener("input", () => {
    awaitingChange = true;
    invalidate();
  }, true);
  fieldsHost.addEventListener("focusout", () => {
    if (awaitingChange) refresh();
  });
  for (const item of [game, mode, randomized]) item.addEventListener("change", () => refresh());
  dialog.addEventListener("close", () => {
    if (dialog.open) return;
    invalidate();
    const focus = started
      ? document.querySelector<HTMLElement>('#board [tabindex="0"]') : element("new-game");
    (focus && !focus.closest("[inert]") && focus.getClientRects().length ? focus : element("games-toggle"))
      .focus({ preventScroll: true });
  });

  form.addEventListener("submit", async event => {
    event.preventDefault();
    const selection = prepared;
    if (!selection || submit.disabled || submitting) return;
    submitting = true;
    submit.disabled = true;
    error.textContent = "";
    const name = titleField.value.trim();
    const playMode = mode.value === "online" ? "online" : "local";
    const defaultTitle = playMode === "online" && selection.title.length > maxMatchTitleLength
      ? selection.title.slice(0, maxMatchTitleLength - 1).trimEnd() + "…" : selection.title;
    const seat = selectSeat.value === "spectator" ? null : Number(selectSeat.value);
    const randomizeSeats = randomized.checked;
    const listed = element<HTMLInputElement>("setup-public").checked;
    const clock = setting("setup-clock");
    const [minutes, seconds] = clock.split("+").map(Number);
    try {
      await create({
        config: selection.config, title: name || defaultTitle,
        mode: playMode, seat, randomizeSeats, listed,
        ...(clock && { clock: { initialMs: minutes * 60_000, incrementMs: seconds * 1000 } }),
      });
      started = true;
      dialog.close();
    } catch (failure) {
      error.textContent = (failure as Error).message;
    } finally {
      submitting = false;
      submit.disabled = !prepared;
    }
  });
  return (onlineAllowed: boolean, preferred = "local") => {
    started = false;
    onlineAvailable = onlineAllowed;
    mode.value = onlineAllowed && preferred === "online" ? "online" : "local";
    titleField.value = "";
    for (const setup of setups.values()) setup.begin?.();
    refresh();
    dialog.showModal();
    game.focus();
  };
}
