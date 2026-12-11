export const fields = `
  <label>Board
    <select id="chess-geometry">
      <option value="standard">Standard 8×8</option>
      <option value="960">Chess960</option>
      <option value="hexagonal">Experimental hexagonal chess</option>
      <option value="8x10">Experimental 8×10</option>
      <option value="10x8">Experimental 10×8</option>
      <option value="cylinder">Experimental cylinder 8×8</option>
    </select>
  </label>
  <p id="chess-wrap-help" class="panel-note" hidden>The a and h files are adjacent. Play uses the usual ranks and omits castling.</p>
  <p id="chess-hex-help" class="panel-note" hidden>Play on 91 cells with three bishops per side. Pawns capture into neighboring files.</p>
  <div id="chess-960-setup" hidden>
    <div id="chess-960-options" class="inline-actions">
      <label>Starting position number<input id="chess-960-number" type="number" min="0" max="959" step="1" value="518" required></label>
      <button id="chess-960-random" type="button">Randomize</button>
    </div>
    <p class="panel-note">To castle, select the king and then its rook.</p>
  </div>
  <details id="chess-fen-setup">
    <summary>Custom starting position</summary>
    <label>FEN<textarea id="setup-fen" class="code-input" rows="2" spellcheck="false"></textarea></label>
  </details>
`;
