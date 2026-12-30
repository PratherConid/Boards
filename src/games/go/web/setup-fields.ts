export const fields = `
  <fieldset>
    <legend>Rule settings</legend>
    <label>Rules preset<select id="go-preset"></select></label>
    <div class="rule-fields">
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
      <details id="go-scoring-generator" data-setup-draft>
        <summary>Generate scoring</summary>
        <label>Scoring rule<select id="go-scoring-method"></select></label>
        <div id="go-owners" class="go-scoring"></div>
        <p class="panel-note">Check each color’s owners. Generating or choosing a preset replaces all scoring values.</p>
        <div class="inline-actions">
          <button id="go-generate-scoring" type="button">Generate scoring rule</button>
          <span id="go-scoring-status" class="small-meta" role="status"></span>
        </div>
      </details>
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
