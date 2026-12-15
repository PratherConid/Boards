import { element } from "../../../web/dom.js";
import { installBoardConstructor } from "../../../web/setup/cleg-constructor.js";
import { mountSetupFields, type InstallGameSetup } from "../../../web/setup/fields.js";
import { installPrograms, moveProgramFields } from "../../../web/setup/move-programs.js";
import { installStartingPosition } from "../../../web/setup/starting-position.js";
import { chessLayout, type ChessLayout } from "../../chess/board.js";
import { amazonPrograms, amazonsRules } from "../rules.js";

const reference = `
  <p>Queen defines <code>pseudoLegalMove(A,T)</code> for both phases. For a landing,
  <code>source(A)</code> selects your queens. For a shot, it selects only the moved queen, after relocation.</p>
  <p><code>empty(T)</code> and <code>available(T)</code> both mean empty. <code>occupied(T)</code> includes queens
  and blocked cells. <code>blocked(T)</code> selects just the arrows.</p>
  <p>Use <code>side(S)</code>, <code>piece(A,queen,S)</code>, <code>friendly(A)</code> or <code>enemy(A)</code>
  to test ownership. Sides are <code>white</code> and <code>black</code>. Captures are never allowed.</p>
  <p>For one step along a board edge, replace Queen with</p>
  <pre>pseudoLegalMove(A,T) :- source(A), adjacent(A,T), empty(T).</pre>`;

const markup = `
  <p id="amazons-wrap-help" class="panel-note" hidden>The first and last files are adjacent.</p>
  <label>Starting Position
    <select id="amazons-start">
      <option value="ordinary">Ordinary</option>
      <option value="randomized">Randomized</option>
      <option value="custom">Custom</option>
    </select>
  </label>
  <div id="amazons-random-options" hidden>
    <p class="panel-note">Scatter four queens per side on eight different cells.</p>
    <button id="amazons-randomize" type="button">Randomize again</button>
  </div>
  <div id="amazons-custom" hidden>
    <label>Position
      <textarea id="amazons-position" class="code-input" rows="4" spellcheck="false" autocapitalize="off"
        aria-describedby="amazons-position-help" required></textarea>
    </label>
    <p id="amazons-position-help" class="panel-note">Start with w or b for the side to move.
      Prefix each cell label with Q for White, q for Black or X for a blocked cell.
      Enter at least one queen per side.</p>
  </div>
  ${moveProgramFields("amazons", reference)}`;

function initialText(board: ChessLayout, seed?: number): string {
  try {
    return amazonsRules({ ...board, seed }).resolved.position;
  } catch {
    // A board too small for eight queens may still fit a custom opening.
    if (board.variant === "graph") {
      const { vertices } = board.board;
      return `w Q${vertices[0].label} q${vertices[vertices.length - 1].label}`;
    }
    return board.variant === "hexagonal" ? "w Qa1 qc1"
      : `w Qa1 qb${board.dimensions.height}`;
  }
}

export const installAmazonsSetup: InstallGameSetup = (host, changed) => {
  const fields = mountSetupFields(host, markup);
  const editor = installBoardConstructor(fields, { game: "amazons", preset: "rect_10_10", source: "rectB(10, 10);" }, changed);
  const opening = installStartingPosition({
    game: "amazons", classify: chessLayout,
    ordinary: board => board.variant === "rectangular" || board.variant === "cylinder",
  }, changed);
  const programs = installPrograms("amazons", amazonPrograms, amazonsRules().resolved.programs,
    "Define pseudoLegalMove(A,T) for both the queen move and the arrow shot. Only empty targets are allowed.", changed);
  const position = element<HTMLTextAreaElement>("amazons-position");
  const drafts = new Map<string, string>();
  let editing: string | undefined;
  position.addEventListener("input", () => {
    if (editing) drafts.set(editing, position.value);
    changed(160);
  });
  position.addEventListener("change", () => changed());

  return {
    fields,
    previewAfter: editor.programField,
    begin() { editor.begin(); opening.begin(); },
    async read() {
      const { board: graph } = await editor.read();
      const { board, key, custom, seed } = opening.read(graph);
      element("amazons-wrap-help").hidden = board.variant !== "cylinder";
      position.disabled = !custom;
      if (custom && editing !== key) {
        position.value = drafts.get(key) ?? initialText(board, seed);
      }
      editing = custom ? key : undefined;
      const start = custom ? { position: position.value.trim() } : seed === undefined ? {} : { seed };
      return { config: { game: "amazons", ...board, ...start, programs: programs() } };
    },
  };
};
