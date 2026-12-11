import { uniformIndex } from "../../../core/chance.js";
import { boardPresetNames, type BoardPresetName } from "../../../core/cleg/board-presets.js";
import { compileClegBoard } from "../../../core/cleg/index.js";
import { withBrowserClegFonts } from "../../cleg-files.js";

interface ConstructorOptions {
  readonly game: string;
  readonly preset: BoardPresetName;
  readonly source: string;
}

function presetLabel(name: string): string {
  const rectangle = /^rect_(\d+)_(\d+)$/.exec(name);
  return rectangle ? `${rectangle[1]}×${rectangle[2]}` : name.replaceAll("_", " ");
}

export function installBoardConstructor(host: HTMLElement, options: ConstructorOptions, changed: () => void) {
  const fields = document.createElement("fieldset");
  fields.className = "cleg-constructor";
  fields.innerHTML = `
    <legend>Board Constructor</legend>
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
  let previewTimer: ReturnType<typeof setTimeout> | undefined;
  let cached: { source: string; seed: number; board: ReturnType<typeof buildBoard> } | undefined;

  function buildBoard(source: string, seed: number) {
    return withBrowserClegFonts(() => compileClegBoard(source, seed));
  }

  function edit(immediate: boolean) {
    generation++;
    pendingPreset = undefined;
    select.value = "";
    clearTimeout(previewTimer);
    if (immediate) changed();
    else previewTimer = setTimeout(changed, 220);
  }

  program.addEventListener("input", () => edit(false));
  program.addEventListener("change", () => edit(true));
  select.addEventListener("change", () => {
    clearTimeout(previewTimer);
    const request = ++generation;
    const name = select.value;
    pendingPreset = name ? fetch(`/board_presets/${encodeURIComponent(name)}.cleg`).then(async response => {
      if (!response.ok) throw new Error(`Could not load Cleg preset '${name}'.`);
      const source = await response.text();
      if (request === generation) program.value = source;
    }) : undefined;
    changed();
  });

  return {
    begin() { boardSeed = undefined; },
    async read() {
      const seed = boardSeed ??= uniformIndex(2 ** 32);
      await pendingPreset;
      const source = program.value;
      if (cached?.source !== source || cached.seed !== seed) {
        cached = { source, seed, board: buildBoard(source, seed) };
      }
      return { board: await cached.board, seed };
    },
    title: () => select.selectedOptions[0].text,
  };
}
