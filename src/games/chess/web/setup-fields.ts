import { moveProgramFields } from "../../../web/setup/move-programs.js";
import { startingPositionField } from "../../../web/setup/starting-position.js";

export const fields = `
  <p id="chess-hex-help" class="panel-note" hidden>trihexB(5) gives the 91-cell Gliński board.</p>
  <p id="chess-wrap-help" class="panel-note" hidden>The first and last files are adjacent. There is no castling.</p>
  <p id="chess-graph-help" class="panel-note" hidden>Ordinary places eight pieces per side at opposite ends of the board
    and adds pawns on neighboring vertices. Randomized scatters both armies over 32 vertices.
    Pawns can follow any edge to an empty vertex at a higher rank for White or a lower rank for Black.
    They promote when no edge continues ahead. Edit Move Independent to change these directions.</p>
  ${startingPositionField("chess")}
  <div id="chess-random-options" class="inline-actions" hidden>
    <label id="chess-960-label">Chess960 number<input id="chess-960-number" type="number" min="0" max="959" required></label>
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
  ${moveProgramFields("chess", `
      <p>Move Independent defines <code>ahead(A,S,T)</code>, <code>forward(A,S,T)</code> and <code>pawnDiagonal(A,S,T)</code>. Other inputs include <code>home(A,S)</code>, <code>promotion(P)</code> and <code>castle(C,S,A,T,R)</code>.</p>
      <p>Piece programs can use <code>source(A)</code>, <code>side(S)</code>, <code>piece(A,K,S)</code>, <code>empty(T)</code>, <code>occupied(T)</code>, <code>friendly(T)</code>, <code>enemy(T)</code> and <code>available(T)</code>. Use lowercase piece names, <code>white</code> and <code>black</code>.</p>
      <p>For a king that moves like a knight, replace its program with</p>
      <pre>attacks(A,T) :- source(A), jump(A,T).
pseudoLegalMove(A,T) :- attacks(A,T), available(T).</pre>
      <p>When Check Attack on King is off, <code>enemy(T)</code> and <code>available(T)</code> include the opposing king. Save custom games with Boards JSON.</p>`)}
`;
