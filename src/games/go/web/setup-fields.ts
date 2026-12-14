export const fields = `
  <fieldset>
    <legend>Rule settings</legend>
    <label>Rules preset
      <select id="go-preset">
        <option value="standard">Go</option>
        <option value="forced">Forced-pass-only Go</option>
        <option value="two-ply">Two-ply Go</option>
        <option value="three">Three-player Go</option>
        <option value="four">Four-color Go</option>
        <option value="friend">3 Friend Go</option>
        <option value="coin">3 Coin Go</option>
      </select>
    </label>
    <div class="rule-fields">
      <label>Scoring
        <select id="go-scoring">
          <option value="area">Area</option><option value="territory">Territory and captures</option>
          <option value="stone">Stones only</option><option value="territoryonly">Territory only</option>
        </select>
      </label>
      <label>Ko rule
        <select id="go-ko">
          <option value="situational">Situational superko</option><option value="positional">Positional superko</option>
          <option value="simple">Simple ko</option>
        </select>
      </label>
      <label>Komi by seat<input id="go-komi" placeholder="0, 7.5" spellcheck="false"></label>
      <label>Ply limit<input id="go-plies" type="number" min="0" step="1" placeholder="Unlimited"></label>
      <label>Number of seats<input id="go-seat-count" type="number" min="1" step="1" required></label>
      <label class="choice"><input id="go-forced" type="checkbox"> Pass only when forced</label>
      <label class="choice"><input id="go-suicide" type="checkbox"> Allow self-capture</label>
    </div>
    <details id="go-stone-editor">
      <summary>Stone Colors</summary>
      <div id="go-stones"></div>
      <button id="go-add-stone" type="button">Add color</button>
      <p id="go-stone-error" class="error" role="alert"></p>
    </details>
    <details id="go-turn-editor">
      <summary>Turn schedule</summary>
      <div id="go-turns"></div>
      <p id="go-turn-error" class="error" role="alert"></p>
      <button id="go-add-turn" type="button">Add turn</button>
    </details>
    <details>
      <summary>Advanced rules JSON</summary>
      <label>Rules<textarea id="setup-rules" class="code-input" rows="8" spellcheck="false"></textarea></label>
    </details>
  </fieldset>
`;
