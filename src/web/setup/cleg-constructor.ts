import { uniformIndex } from "../../core/chance.js";
import { boardPresetNames, boardPresetUrl, type BoardPresetName } from "../../assets/cleg-presets.js";
import { compileClegBoard } from "../../core/cleg/index.js";
import { withBrowserClegFonts } from "../cleg-files.js";
import type { SetupChanged } from "./fields.js";

interface ConstructorOptions {
  readonly game: string;
  readonly preset: BoardPresetName;
  readonly source: string;
}

function presetLabel(name: string): string {
  const rectangle = /^rect_(\d+)_(\d+)$/.exec(name);
  return rectangle ? `${rectangle[1]}×${rectangle[2]}` : name.replaceAll("_", " ");
}

export function installBoardConstructor(host: HTMLElement, options: ConstructorOptions, changed: SetupChanged) {
  const fields = document.createElement("fieldset");
  fields.className = "cleg-constructor";
  fields.innerHTML = `
    <legend>Board Constructor
      <button type="button" class="quiet" aria-haspopup="dialog" aria-controls="cleg-reference-dialog">Cleg reference</button>
    </legend>
    <label>Cleg preset<select></select></label>
    <label>Cleg program<textarea class="code-input" rows="5" spellcheck="false"></textarea></label>
  `;
  const select = fields.querySelector("select")!;
  const program = fields.querySelector("textarea")!;
  select.id = `${options.game}-board-preset`;
  program.id = `${options.game}-cleg-source`;
  select.replaceChildren(new Option("Custom Cleg program", ""),
    ...boardPresetNames.map(name => new Option(presetLabel(name), name)));
  select.value = options.preset;
  program.value = options.source;
  host.prepend(fields);

  let boardSeed: number | undefined;
  let generation = 0;
  let pendingPreset: Promise<void> | undefined;
  let cached: { source: string; seed: number; board: ReturnType<typeof buildBoard> } | undefined;

  function buildBoard(source: string, seed: number) {
    return withBrowserClegFonts(() => compileClegBoard(source, seed));
  }

  function edit(delayMs: number) {
    generation++;
    pendingPreset = undefined;
    select.value = "";
    changed(delayMs);
  }

  program.addEventListener("input", () => edit(220));
  program.addEventListener("change", () => edit(0));
  select.addEventListener("change", () => {
    const request = ++generation;
    const name = select.value;
    pendingPreset = name ? fetch(boardPresetUrl(name)).then(async response => {
      if (!response.ok) throw new Error(`Could not load Cleg preset '${name}'.`);
      const source = await response.text();
      if (request === generation) program.value = source;
    }) : undefined;
    changed();
  });

  return {
    programField: program.parentElement!,
    begin() { boardSeed = undefined; },
    async read() {
      const seed = boardSeed ??= uniformIndex(2 ** 32);
      await pendingPreset;
      const source = program.value;
      if (cached?.source !== source || cached.seed !== seed) {
        cached = { source, seed, board: buildBoard(source, seed) };
      }
      return { board: await cached.board, source, seed };
    },
    title: () => select.selectedOptions[0].text,
  };
}
