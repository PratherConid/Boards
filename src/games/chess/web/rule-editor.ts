import { element } from "../../../web/dom.js";
import type { SetupChanged } from "../../../web/setup/fields.js";
import { predicateReference } from "../../../web/setup/move-programs.js";
import { pieceNames } from "../pieces.js";
import type { ChessExtensions, ChessPrograms, CustomPiece } from "../rules.js";

export const ruleFields = `
  <fieldset class="move-programs" id="chess-base">
    <legend>Base Definitions</legend>
    <details><summary>Default</summary><pre id="chess-base-default"></pre></details>
    <label>Additional definitions
      <textarea id="chess-base-definitions" class="code-input" rows="4" spellcheck="false"
        autocapitalize="off" placeholder="leap(A,T) :- straight(A,B,T)."></textarea>
    </label>
    <p class="panel-note">These Datalog rules run once per game. Add new relations using the default definitions and board geometry. Position facts belong in move rules.</p>
  </fieldset>
  <fieldset class="move-programs" id="chess-programs">
    <legend>Move Rules</legend>
    <div id="chess-builtins"></div>
    <p class="panel-note">Use G for General, A for Advisor, E for Elephant, H for Horse, T for Chariot, C for Cannon and S for Soldier. Uppercase is White (red characters) and lowercase is Black. Each side needs exactly one King or General. New pieces need a unique name and an unused letter.</p>
    <div id="chess-custom-pieces"></div>
    <button id="chess-add-piece" type="button">Add piece</button>
    ${predicateReference(`
      <p><code>homeHalf(A,S)</code> places a cell on side S of the board, split halfway along the rank axis. Both sides include any cells on the midline.</p>
      <p><code>crossedRiver(A,S)</code> identifies the opposite half beyond the midline. Use <code>palaceCenter(A,S)</code>, <code>palace(A,S)</code> and <code>palaceDiagonal(A,S,T)</code> for the center, area and diagonal steps of each palace.</p>
      <p>Define <code>attacks(A,T)</code> for attacked squares, including the opposing King or General, and <code>pseudoLegalMove(A,T)</code> for destinations. Each piece has private helper relations.</p>
      <p>Use <code>source(A)</code>, <code>side(S)</code>, <code>piece(A,K,S)</code>, <code>empty(T)</code>, <code>occupied(T)</code>, <code>friendly(T)</code>, <code>enemy(T)</code> and <code>available(T)</code>. Piece names are lowercase constants, as are <code>white</code> and <code>black</code>.</p>
      <p>When attack checking is off, <code>enemy(T)</code> and <code>available(T)</code> include the opposing King or General. Save custom games with Boards JSON.</p>`)}
  </fieldset>`;

export function installRuleEditor(defaults: ChessPrograms, changed: SetupChanged): () => ChessExtensions {
  element("chess-base-default").textContent = defaults.base_definitions;
  const extra = element<HTMLTextAreaElement>("chess-base-definitions");
  for (const section of [element("chess-base"), element("chess-programs")]) {
    section.addEventListener("input", event => { if (event.target instanceof HTMLTextAreaElement) changed(250); });
    section.addEventListener("change", event => { if (event.target instanceof HTMLTextAreaElement) changed(); });
  }
  for (const name of pieceNames) {
    const box = document.createElement("details");
    const heading = document.createElement("summary");
    const rules = document.createElement("pre");
    heading.textContent = name[0].toUpperCase() + name.slice(1);
    rules.textContent = defaults[name];
    box.append(heading, rules);
    element("chess-builtins").append(box);
  }

  const editors = new Map<HTMLDetailsElement, () => CustomPiece>();
  const addButton = element<HTMLButtonElement>("chess-add-piece");
  function addPiece() {
    const box = document.createElement("details");
    box.open = true;
    box.className = "custom-piece";
    box.innerHTML = `
      <summary></summary>
      <div class="rule-fields">
        <label>Piece name<input type="text" class="piece-name" placeholder="jumper" autocapitalize="off" spellcheck="false"></label>
        <label>Symbol<input type="text" class="piece-symbol" maxlength="1" placeholder="J" autocapitalize="characters"></label>
      </div>
      <label>Datalog program<textarea class="code-input" rows="8" spellcheck="false" autocapitalize="off"></textarea></label>
      <button type="button">Remove piece</button>`;
    const name = box.querySelector<HTMLInputElement>(".piece-name")!;
    const symbol = box.querySelector<HTMLInputElement>(".piece-symbol")!;
    const program = box.querySelector("textarea")!;
    const heading = box.querySelector("summary")!;
    function update() {
      const letter = symbol.value.toUpperCase();
      heading.textContent = (name.value.trim() || "New piece") + (letter ? ` · ${letter}/${letter.toLowerCase()}` : "");
    }
    update();
    box.addEventListener("input", update);
    box.addEventListener("change", update);
    box.querySelector("button")!.addEventListener("click", () => {
      editors.delete(box);
      box.remove();
      addButton.focus();
      changed();
    });
    editors.set(box, () => ({ name: name.value.trim(), symbol: symbol.value, program: program.value }));
    element("chess-custom-pieces").append(box);
    name.focus();
    changed();
  }
  addButton.addEventListener("click", addPiece);
  return () => ({
    ...(extra.value.trim() && { baseDefinitions: extra.value }),
    ...(editors.size && { customPieces: Array.from(editors.values(), read => read()) }),
  });
}
