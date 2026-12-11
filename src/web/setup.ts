import { openGame, type GameConfig, type OpenGame } from "../games/catalog.js";
import { uniformIndex } from "../core/chance.js";
import type { CheckersVariant } from "../games/checkers/rules.js";
import type { GomokuVariant } from "../games/gomoku/rules.js";
import type { TimeControl } from "../match/clock.js";
import { BoardSurface } from "./board/surface.js";
import { element } from "./dom.js";
import { boardPresenter } from "./games/board-presenters.js";
import { installGoSetup } from "./setup-go.js";

export interface SetupRequest {
  readonly config: GameConfig;
  readonly title: string;
  readonly mode: "local" | "online";
  readonly seat: number | null;
  readonly randomizeSeats?: boolean;
  readonly listed: boolean;
  readonly clock?: TimeControl;
}

function setting(id: string): string {
  return element<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(id).value;
}

export function installSetup(create: (request: SetupRequest) => Promise<void> | void) {
  const dialog = element<HTMLDialogElement>("setup-dialog");
  const form = element<HTMLFormElement>("setup-form");
  const game = element<HTMLSelectElement>("setup-game");
  const mode = element<HTMLSelectElement>("setup-mode");
  const online = mode.querySelector<HTMLOptionElement>('option[value="online"]')!;
  const selectSeat = element<HTMLSelectElement>("setup-seat");
  const randomized = element<HTMLInputElement>("setup-random-seats");
  const error = element("setup-error");
  const submit = element<HTMLButtonElement>("setup-submit");
  const holder = element("setup-preview-holder");
  const preview = new BoardSurface(element("setup-preview-board"), holder);
  let onlineAvailable = false;
  let started = false;
  let cached: { key: string; game: OpenGame } | undefined;

  function config(): GameConfig {
    switch (game.value) {
      case "chess": {
        const fen = setting("setup-fen").trim();
        const geometry = setting("chess-geometry");
        if (geometry === "hexagonal") return { game: "chess", variant: "hexagonal" };
        if (geometry === "960") return { game: "chess", variant: "chess960", ...(fen ? { fen } : { number: Number(setting("chess-960-number")) }) };
        if (geometry === "cylinder") return { game: "chess", ...(fen && { fen }), dimensions: { width: 8, height: 8, wrapFiles: true } };
        const [width, height] = geometry.split("x").map(Number);
        return { game: "chess", ...(fen && { fen }), ...(geometry !== "standard" && { dimensions: { width, height } }) };
      }
      case "othello": return { game: "othello" };
      case "amazons": return { game: "amazons" };
      case "checkers": return { game: "checkers", variant: setting("checkers-variant") as CheckersVariant };
      case "quantum-go": return {
        game: "quantum-go", size: Number(setting("quantum-size")), maxWorlds: Number(setting("quantum-limit")),
      };
      case "gomoku": return {
        game: "gomoku", variant: setting("gomoku-variant") as GomokuVariant, size: Number(setting("gomoku-size")),
      };
      case "hex": return {
        game: "hex", size: Number(setting("hex-size")), swap: element<HTMLInputElement>("hex-swap").checked,
      };
      case "dots": return { game: "dots", columns: Number(setting("dots-columns")), rows: Number(setting("dots-rows")) };
      default: return { game: "go", rules: go.read() };
    }
  }

  function open(definition: GameConfig): OpenGame {
    const key = JSON.stringify(definition);
    if (cached?.key !== key) cached = { key, game: openGame(definition) };
    return cached.game;
  }

  function update() {
    const sections = ["chess", "go", "checkers", "gomoku", "hex", "dots", "quantum"];
    for (const sectionId of sections) {
      const section = element(`${sectionId}-setup`);
      section.hidden = game.value !== (sectionId === "quantum" ? "quantum-go" : sectionId);
      for (const field of section.querySelectorAll<HTMLInputElement>("input")) field.disabled = section.hidden;
    }
    online.disabled = !onlineAvailable || game.value === "quantum-go";
    element("chess-wrap-help").hidden = setting("chess-geometry") !== "cylinder";
    const hexagonal = setting("chess-geometry") === "hexagonal";
    element("chess-hex-help").hidden = !hexagonal;
    element("chess-fen-setup").hidden = hexagonal;
    const show960 = game.value === "chess" && setting("chess-geometry") === "960";
    const numbered = show960 && !setting("setup-fen").trim();
    element("chess-960-setup").hidden = !show960;
    element<HTMLInputElement>("chess-960-number").disabled = !numbered;
    element<HTMLButtonElement>("chess-960-random").disabled = !numbered;
    if (online.disabled && mode.value === "online") mode.value = "local";
    element("setup-online").hidden = mode.value !== "online";
    try {
      const start = open(config());
      const info = start.info;
      const board = info.board.vertices.length;
      preview.setGame(info, boardPresenter(info.id));
      const summary = `${board} ${preview.pointName} · ${info.seats.length} seats`;
      holder.hidden = false;
      holder.setAttribute("aria-label", `${info.title} board preview with ${board} ${preview.pointName}`);
      preview.update(start.view(0), [], []);
      element("setup-preview").textContent = summary;
      const previous = selectSeat.value;
      const seats = randomized.checked ? [new Option("Player", "0")]
        : info.seats.map((name, seat) => new Option(name, String(seat)));
      selectSeat.replaceChildren(...seats, new Option("Spectator", "spectator"));
      if (previous === "spectator" || (previous && Number(previous) < seats.length)) selectSeat.value = previous;
      error.textContent = "";
    } catch (failure) {
      holder.hidden = true;
      element("setup-preview").textContent = "";
      error.textContent = (failure as Error).message;
    }
  }

  const go = installGoSetup(update);
  const fields = [
    "chess-geometry", "chess-960-number", "checkers-variant", "gomoku-variant", "gomoku-size",
    "hex-size", "hex-swap", "dots-columns", "dots-rows", "quantum-size", "quantum-limit", "setup-fen",
  ];
  for (const item of [game, mode, randomized, ...fields.map(id => element(id))]) {
    item.addEventListener("change", update);
  }
  element("chess-960-random").addEventListener("click", () => {
    element<HTMLInputElement>("chess-960-number").value = String(uniformIndex(960));
    update();
  });
  go.initialize();
  dialog.addEventListener("close", () => {
    const focus = started
      ? document.querySelector<HTMLElement>('#board [tabindex="0"]') : element("new-game");
    (focus && !focus.closest("[inert]") && focus.getClientRects().length ? focus : element("games-toggle"))
      .focus({ preventScroll: true });
  });

  form.addEventListener("submit", async event => {
    event.preventDefault();
    submit.disabled = true;
    error.textContent = "";
    try {
      const definition = config();
      const start = open(definition);
      const clock = setting("setup-clock");
      const [minutes, seconds] = clock.split("+").map(Number);
      const title = definition.game === "go" ? go.title() : definition.game === "chess" && definition.number !== undefined
        ? `Chess960 · #${definition.number}` : start.info.title;
      await create({
        config: definition, title: setting("setup-title").trim() || title,
        mode: mode.value === "online" ? "online" : "local",
        seat: selectSeat.value === "spectator" ? null : Number(selectSeat.value),
        randomizeSeats: randomized.checked,
        listed: element<HTMLInputElement>("setup-public").checked,
        ...(clock && { clock: { initialMs: minutes * 60_000, incrementMs: seconds * 1000 } }),
      });
      started = true;
      dialog.close();
    } catch (failure) {
      error.textContent = (failure as Error).message;
    } finally {
      submit.disabled = false;
    }
  });
  return (onlineAllowed: boolean, preferred = "local") => {
    started = false;
    onlineAvailable = onlineAllowed;
    mode.value = onlineAllowed && preferred === "online" ? "online" : "local";
    element<HTMLInputElement>("setup-title").value = "";
    update();
    dialog.showModal();
    game.focus();
  };
}
