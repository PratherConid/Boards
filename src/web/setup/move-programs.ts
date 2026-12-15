import { element } from "../dom.js";
import type { SetupChanged } from "./fields.js";

export function predicateReference(reference: string) {
  return `
    <details class="panel-note">
      <summary>Predicate reference</summary>
      <p>Uppercase names are variables. End each clause with a period. Use <code>%</code> for comments and <code>not</code> for negation. Bind variables in a positive relation first.</p>
      <p>Board inputs include <code>cell(A)</code>, <code>step(A,D,B)</code>, <code>axis(D)</code>, <code>diagonalDir(D)</code> and <code>bend(D,E)</code>. Cell numbers start at 0.</p>
      <p>On arbitrary graphs, <code>link(A,B)</code> supplies each edge in both directions. There are no grid directions. The Base Definitions program derives turns and straight paths from links.</p>
      <p>For adjacent vertices, <code>higher(A,B)</code> means B has a larger second coordinate. <code>sameFile(A,B)</code> compares the first coordinates for equality and <code>sameRank(A,B)</code> compares the second.</p>
      ${reference}
    </details>`;
}

export function moveProgramFields(game: string, reference: string) {
  return `
  <details id="${game}-programs" class="move-programs">
    <summary>Move Rules (Datalog)</summary>
    <div class="inline-actions">
      <label>Program<select id="${game}-program-name"></select></label>
      <button type="button" id="${game}-reset-program">Reset program</button>
    </div>
    <p id="${game}-program-help" class="panel-note"></p>
    <div id="${game}-editors"></div>
    ${predicateReference(reference)}
  </details>
`;
}

export function installPrograms<Name extends string>(
  game: string, names: readonly Name[], defaults: Readonly<Record<Name, string>>,
  pieceHelp: string, changed: SetupChanged,
) {
  const select = element<HTMLSelectElement>(game + "-program-name");
  const editors = element(game + "-editors");
  const help = element(game + "-program-help");
  const reset = element<HTMLButtonElement>(game + "-reset-program");
  const entries = names.map(name => {
    const label = name.split("_").map(word => word[0].toUpperCase() + word.slice(1)).join(" ");
    const option = new Option(label, name);
    select.add(option);
    const area = document.createElement("textarea");
    area.id = game + "-program-" + name;
    area.className = "code-input";
    area.setAttribute("aria-label", label + " Datalog program");
    area.setAttribute("aria-describedby", help.id);
    area.spellcheck = false;
    area.autocapitalize = "off";
    area.autocomplete = "off";
    area.rows = Math.min(14, Math.max(6, defaults[name].split("\n").length));
    area.value = defaults[name];
    editors.append(area);
    return { name, label, area, option };
  });

  function display() {
    for (const { name, label, area, option } of entries) {
      const edited = area.value !== defaults[name];
      option.text = label + (edited ? " (edited)" : "");
      area.hidden = name !== select.value;
      if (!area.hidden) reset.disabled = !edited;
    }
    help.textContent = select.value === "base_definitions"
      ? "Runs once per game. Define board relations here for all pieces. Position facts are available only in piece programs."
      : pieceHelp;
  }
  select.addEventListener("change", display);
  editors.addEventListener("input", () => { display(); changed(300); });
  editors.addEventListener("change", () => { display(); changed(); });
  reset.addEventListener("click", () => {
    const { name, area } = entries[select.selectedIndex];
    area.value = defaults[name];
    display();
    changed();
  });
  display();
  return (): Partial<Record<Name, string>> => {
    const edits: Partial<Record<Name, string>> = {};
    for (const { name, area } of entries) {
      if (area.value !== defaults[name]) edits[name] = area.value;
    }
    return edits;
  };
}
