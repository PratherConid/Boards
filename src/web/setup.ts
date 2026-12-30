import { openGame, type GameRequest, type OpenGame } from "../games/catalog.js";
import { onlineRestriction } from "../match/game-modes.js";
import { maxMatchTitleLength, type MatchSetup, type OnlineSetup } from "../match/protocol.js";
import { BoardSurface } from "./board/surface.js";
import { element } from "./dom.js";
import { boardPresenter } from "./board-presenters.js";
import { setting, type GameSetup, type SetupChanged } from "./setup/fields.js";
import { Seats } from "./setup/seats.js";
import type { LocalEngines } from "./match-access.js";
import { gameSetups } from "./setup-registry.js";

type SetupRequest =
  | (MatchSetup & { readonly mode: "local"; readonly engines: LocalEngines })
  | (OnlineSetup & { readonly mode: "online" });

export function installSetup(create: (request: SetupRequest, signal: AbortSignal) => Promise<void> | void) {
  const dialog = element<HTMLDialogElement>("setup-dialog");
  const form = element<HTMLFormElement>("setup-form");
  const game = element<HTMLSelectElement>("setup-game");
  const titleField = element<HTMLInputElement>("setup-title");
  titleField.maxLength = maxMatchTitleLength;
  const mode = element<HTMLSelectElement>("setup-mode");
  const online = mode.querySelector<HTMLOptionElement>('option[value="online"]')!;
  const assignments = new Seats("setup");
  const onlineFields = element<HTMLFieldSetElement>("setup-online");
  const randomized = element<HTMLInputElement>("setup-random-seats");
  const error = element("setup-error");
  const submit = element<HTMLButtonElement>("setup-submit");
  const fieldsHost = element("setup-game-fields");
  const holder = element("setup-preview-holder");
  const caption = element("setup-preview");
  const previewBoard = element("setup-preview-board");
  const preview = new BoardSurface(previewBoard);
  const setups = new Map<string, GameSetup>();
  let onlineAvailable = false;
  let started = false;
  let submission: AbortController | undefined;
  let prepared: MatchSetup | undefined;
  let awaitingChange = false;
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cached: { key: string; game: OpenGame } | undefined;

  function open(config: GameRequest): OpenGame {
    const key = JSON.stringify(config);
    if (cached?.key !== key) cached = { key, game: openGame(config) };
    return cached.game;
  }

  function showPreview(start: OpenGame, detail?: string): void {
    const info = start.info;
    preview.setGame(info, boardPresenter(info));
    const seats = info.seats.length === 1 ? "1 seat" : `${info.seats.length} seats`;
    const summary = `${info.board.vertices.length} ${preview.pointName} · ${seats}${detail ? ` · ${detail}` : ""}`;
    previewBoard.hidden = false;
    if (error.parentElement === holder) submit.before(error);
    previewBoard.setAttribute("aria-label", `${info.title} board preview with ${summary}`);
    preview.update(start.view(0), [], []);
    caption.textContent = summary;
    assignments.render(start, !onlineFields.disabled ? { random: randomized.checked } : undefined);
  }

  function invalidate(): number {
    clearTimeout(timer);
    prepared = undefined;
    submit.disabled = true;
    return ++generation;
  }

  async function update(request: number) {
    const current = () => request === generation && dialog.open;
    if (!current()) return;
    const setup = setups.get(game.value)!;
    for (const item of setups.values()) {
      if (item.fields) item.fields.hidden = item.fields.disabled = item !== setup;
    }
    const anchor = setup.previewAfter ?? fieldsHost;
    if (anchor.nextElementSibling !== holder) anchor.after(holder, caption);
    online.disabled = !onlineAvailable || Boolean(onlineRestriction(game.value));
    if (online.disabled && mode.value === "online") mode.value = "local";
    onlineFields.hidden = onlineFields.disabled = mode.value !== "online";
    try {
      const commit = "prepare" in setup ? await setup.prepare() : setup.read;
      if (!current()) return;
      const { config, title, previewDetail } = commit();
      const start = open(config);
      showPreview(start, previewDetail);
      error.textContent = "";
      prepared = { config: start.config, title: title || start.info.title };
      submit.disabled = !!submission;
    } catch (failure) {
      if (!current()) return;
      // Keep the preview's space while editing an incomplete board or rule.
      previewBoard.hidden = true;
      holder.append(error);
      caption.textContent = "";
      error.textContent = (failure as Error).message;
    }
  }

  const refresh: SetupChanged = (delayMs = 0) => {
    awaitingChange = false;
    const request = invalidate();
    if (delayMs) timer = setTimeout(() => { void update(request); }, delayMs);
    else void update(request);
  };
  for (const [id, entry] of Object.entries(gameSetups)) {
    game.append(new Option(entry.title, id));
    setups.set(id, entry.install(fieldsHost, refresh));
  }
  fieldsHost.addEventListener("input", event => {
    // Draft controls affect the game only when their editor explicitly applies them.
    if (event.target instanceof Element && event.target.closest("[data-setup-draft]")) return;
    awaitingChange = true;
    invalidate();
  }, true);
  fieldsHost.addEventListener("focusout", () => {
    if (awaitingChange) refresh();
  });
  game.addEventListener("change", () => assignments.reset());
  for (const item of [game, mode, randomized]) item.addEventListener("change", () => refresh());

  function setSubmission(controller?: AbortController): void {
    submission = controller;
    for (const field of form.querySelectorAll<HTMLElement>(":scope > :not(.dialog-heading)")) field.inert = !!controller;
    submit.disabled = !!controller || !prepared;
  }

  dialog.addEventListener("close", () => {
    if (dialog.open) return;
    submission?.abort();
    setSubmission();
    invalidate();
    const focus = started
      ? document.querySelector<HTMLElement>('#board [tabindex="0"]') : element("new-game");
    (focus && !focus.closest("[inert]") && focus.getClientRects().length ? focus : element("games-toggle"))
      .focus({ preventScroll: true });
  });

  form.addEventListener("submit", async event => {
    event.preventDefault();
    const selection = prepared;
    if (!selection || submission) return;
    const attempt = new AbortController();
    const current = () => dialog.open && submission === attempt && prepared === selection;
    setSubmission(attempt);
    error.textContent = "";
    const name = titleField.value.trim();
    const playMode = mode.value === "online" ? "online" : "local";
    const defaultTitle = playMode === "online" && selection.title.length > maxMatchTitleLength
      ? selection.title.slice(0, maxMatchTitleLength - 1).trimEnd() + "…" : selection.title;
    const clock = setting("setup-clock");
    const [minutes, seconds] = clock.split("+").map(Number);
    try {
      const setup = {
        config: selection.config, title: name || defaultTitle,
        ...(clock && { clock: { initialMs: minutes * 60_000, incrementMs: seconds * 1000 } }),
      };
      await create(playMode === "local" ? { ...setup, mode: "local", engines: assignments.local() } : {
        ...setup, mode: "online", seats: assignments.read(), randomizeSeats: randomized.checked,
        listed: element<HTMLInputElement>("setup-public").checked,
      }, attempt.signal);
      if (!current()) return;
      started = true;
      dialog.close();
    } catch (failure) {
      if (current()) error.textContent = (failure as Error).message;
    } finally {
      if (submission === attempt) setSubmission();
    }
  });
  return (onlineAllowed: boolean, preferred = "local") => {
    submission?.abort();
    setSubmission();
    started = false;
    onlineAvailable = onlineAllowed;
    mode.value = onlineAllowed && preferred === "online" ? "online" : "local";
    titleField.value = "";
    assignments.reset();
    for (const setup of setups.values()) setup.begin?.();
    dialog.showModal();
    refresh();
    game.focus();
  };
}
