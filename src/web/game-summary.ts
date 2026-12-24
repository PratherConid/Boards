import type { PositionView } from "../core/rules.js";
import type { GameDefinition, OpenGame } from "../games/catalog.js";
import { goCaptureTotals } from "../games/go/rules.js";
import { goStatus } from "../games/go/web/status.js";
import { detailRow, disclosure, element, label } from "./dom.js";
import type { MatchAccess } from "./match-access.js";

function prepareStatus(config: GameDefinition, seats: readonly string[]) {
  if (config.game === "go") return goStatus(config.rules, seats);
}

export function seatName(match: MatchAccess, seat: number) {
  const { names } = match;
  const label = match.session.game.info.seats[seat];
  if (!names || !names[seat]) return label;
  const name = names[seat];
  return names.indexOf(name) === names.lastIndexOf(name) ? name : `${name} · ${label}`;
}

function seatDisplay(index: number, detailed: boolean) {
  const item = detailed ? label("tr", "") : label("div", "", "seat-chip");
  const identity = detailed ? label("th", "") : item;
  const field = detailed ? "td" : "span";
  const dot = label("span", "", "seat-dot");
  const occupant = label("span", "", "seat-name");
  const score = label(field, "", detailed ? "seat-score" : "seat-score small-meta");
  const captures = detailed ? label("td", "") : undefined;
  const clock = label(field, "", "seat-clock");
  identity.append(dot, occupant);
  if (detailed) {
    identity.setAttribute("scope", "row");
    item.append(identity);
  }
  item.append(score);
  if (captures) item.append(captures);
  item.append(clock);

  function update(name: string, position: PositionView, color: string | undefined, timed: boolean, captured?: number) {
    const winners = position.result?.winners ?? [];
    item.classList.toggle("active", position.actor === index);
    item.classList.toggle("featured", index === (position.actor ?? winners[0] ?? 0));
    item.classList.toggle("winner", winners.includes(index));
    if (occupant.title !== name) occupant.title = occupant.textContent = name;
    dot.hidden = !color;
    if (color) dot.style.setProperty("--seat-color", color);
    score.hidden = !position.scores;
    if (position.scores) {
      score.textContent = String(position.scores[index]);
      score.title = position.result ? "Final score" : "Current score";
      score.setAttribute("aria-label", `${score.title} ${score.textContent}`);
    }
    if (captures) {
      captures.hidden = captured === undefined;
      if (captured !== undefined) captures.textContent = String(captured);
    }
    clock.hidden = !timed;
    if (timed) clock.dataset.clockSeat = String(index);
    else delete clock.dataset.clockSeat;
  }
  return { item, update };
}

function settings(info: OpenGame["info"], pointName: string, program?: string) {
  const setup = label("section", "", "game-setup");
  const board = program ? disclosure("", label("pre", program, "board-program")) : label("p", "");
  const heading = board.querySelector("summary") ?? board;
  const updatePointName = (name: string) => { heading.textContent = `Board · ${info.board.vertices.length} ${name}`; };
  updatePointName(pointName);
  setup.append(label("h3", `Game · ${info.title}`), board);
  if (info.settings.length) {
    const list = label("dl", "");
    for (const setting of info.settings) detailRow(list, setting.label, setting.value);
    setup.append(list);
  }
  return { setup, updatePointName };
}

/** The setup and panel elements belong to the active game. Navigating the
 * tree updates just the position values, preserving expanded sections. */
function prepareSummary(game: OpenGame, pointName: string) {
  const info = game.info;
  const status = prepareStatus(game.config, info.seats);
  const players = info.seats.map((_, i) => ({ header: seatDisplay(i, false), detail: seatDisplay(i, true) }));
  const header = element("seats");
  header.classList.toggle("many-seats", players.length > 4);
  header.replaceChildren(...players.map(player => player.header.item));
  if (players.length > 4) header.append(label("span", `${players.length} seats`, "seat-count small-meta"));

  const cursor = label("h3", "");
  const live = label("span", "", "small-meta");
  const heading = label("div", "", "panel-row");
  heading.append(cursor, live);
  const roster = label("table", "", "seat-roster");
  roster.setAttribute("aria-label", "All seats");
  const scores = label("th", "Score"), captures = label("th", "Captures"), time = label("th", "Time");
  const columns = roster.createTHead();
  columns.insertRow().append(label("th", "Seat"), scores, captures, time);
  roster.createTBody().append(...players.map(player => player.detail.item));
  const review = label("section", "", "position-summary");
  review.append(heading, roster);
  if (status) review.append(status.panel);
  const { setup, updatePointName } = settings(info, pointName, status?.boardProgram);
  element("game-summary").replaceChildren(setup, review);

  function update(match: MatchAccess, viewed: number, position: PositionView) {
    const { head, clock } = match.session;
    const timed = viewed === head && !!clock;
    cursor.textContent = `Position ${viewed}`;
    live.textContent = viewed === head ? "Live" : `Live position ${head}`;
    scores.hidden = !position.scores;
    const counts = goCaptureTotals(position);
    captures.hidden = !counts;
    time.hidden = !timed;
    columns.hidden = scores.hidden && captures.hidden && time.hidden;
    for (const [index, { header, detail }] of players.entries()) {
      const color = status?.scoreColors
        ? status.scoreColors[index]
        : info.colors[position.seatColors?.[index] ?? index] ?? "transparent";
      const name = match.names?.[index];
      header.update(seatName(match, index), position, color, timed);
      detail.update(name ? `${info.seats[index]} · ${name}` : info.seats[index], position, color, timed, counts?.[index]);
    }
    return status?.update(position);
  }
  return { game, update, updatePointName };
}

export class GameSummary {
  private active?: ReturnType<typeof prepareSummary>;

  updatePointName(name: string): void {
    this.active?.updatePointName(name);
  }

  render(match: MatchAccess, viewed: number, position: PositionView, pointName: string) {
    const { game } = match.session;
    if (this.active?.game !== game) this.active = prepareSummary(game, pointName);
    return this.active.update(match, viewed, position);
  }
}
