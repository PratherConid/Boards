import { ruleFields } from "./rule-editor.js";

export const fields = `
  <p id="chess-hex-help" class="panel-note" hidden>trihexB(5) gives the 91-cell Gliński board.</p>
  <p id="chess-wrap-help" class="panel-note" hidden>The first and last files are adjacent. There is no castling.</p>
  <p id="chess-graph-help" class="panel-note" hidden>Chess places eight pieces per side at opposite ends of the board
    and adds pawns on neighboring vertices.
    Pawns can follow any edge to an empty vertex at a higher rank for White or a lower rank for Black.
    They promote when no edge continues ahead.</p>
  <label>Starting Position
    <select id="chess-start">
      <option value="chess">Chess</option>
      <option value="custom">Custom</option>
    </select>
  </label>
  <label id="chess-randomized-label" class="choice"><input id="chess-randomized" type="checkbox">Randomized</label>
  <div id="chess-random-options" hidden>
    <p class="panel-note">Both sides use the same shuffled order for their eight non-pawns. Pawns stay in place. Castling is off.</p>
    <button id="chess-randomize" type="button">Randomize again</button>
  </div>
  <p id="chess-960-help" class="panel-note" hidden>To castle in Chess960, select the king and then its rook.</p>
  <div id="chess-custom" hidden>
    <label><span id="chess-position-label">FEN</span>
      <textarea id="setup-fen" class="code-input" rows="3" spellcheck="false" autocapitalize="off"
        aria-describedby="chess-position-help" required></textarea>
    </label>
    <label id="chess-castling" class="choice"><input id="chess-960-castling" type="checkbox">Use Chess960 castling</label>
    <p id="chess-position-help" class="panel-note"></p>
  </div>
  <label class="choice"><input id="chess-check-attack-on-king" type="checkbox" aria-describedby="chess-king-help">Check Attack on King</label>
  <p id="chess-king-help" class="panel-note">When off, kings can move into attack or stay under attack. Capturing the opposing king wins.</p>
  <fieldset>
    <legend>Draw limits</legend>
    <p class="panel-note" id="chess-draw-help">Count moves per player. A capture or pawn move resets both counts.</p>
    <div class="rule-fields">
      <label>Allow Draw Claim After<input id="chess-claim-moves" type="number" min="1" step="1" required aria-describedby="chess-draw-help"></label>
      <label>Automatic draw after<input id="chess-automatic-moves" type="number" min="1" step="1" required aria-describedby="chess-draw-help"></label>
    </div>
  </fieldset>
  ${ruleFields}
`;
