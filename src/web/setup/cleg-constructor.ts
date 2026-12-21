import { uniformIndex } from "../../core/chance.js";
import type { EmbeddedGraph } from "../../core/board.js";
import { boardPresetNames, boardPresetUrl, type BoardPresetName } from "../../assets/cleg-presets.js";
import { compileClegBoard } from "../../core/cleg/index.js";
import { withBrowserClegFonts } from "../cleg-files.js";
import type { GameSetupSelection, SetupChanged, SetupCommit } from "./fields.js";

interface ConstructorOptions {
  readonly game: string;
  readonly preset: BoardPresetName;
  readonly source: string;
}

interface ConstructedBoard {
  readonly board: EmbeddedGraph;
  readonly source: string;
  readonly seed: number;
  readonly title: string;
}

function presetLabel(name: string): string {
  const rectangle = /^rect_(\d+)_(\d+)$/.exec(name);
  return rectangle ? `${rectangle[1]}×${rectangle[2]}` : name.replaceAll("_", " ");
}

async function loadPreset(name: string) {
  const response = await fetch(boardPresetUrl(name));
  if (!response.ok) throw new Error(`Could not load Cleg preset '${name}'.`);
  return response.text();
}

async function buildBoard(input: string | Promise<string>, seed: number) {
  const source = await input;
  try {
    const board = await withBrowserClegFonts(() => compileClegBoard(source, seed));
    return { source, board };
  } catch (error) {
    // The current preset should still be editable if its program fails.
    return { source, error };
  }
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
  let preset: Promise<string> | undefined;
  let cached: { input: string | Promise<string>; seed: number; result: ReturnType<typeof buildBoard> } | undefined;

  function edit(delayMs: number) {
    preset = undefined;
    select.value = "";
    changed(delayMs);
  }

  program.addEventListener("input", () => edit(220));
  program.addEventListener("change", () => edit(0));
  select.addEventListener("change", () => {
    preset = select.value ? loadPreset(select.value) : undefined;
    changed();
  });

  return {
    programField: program.parentElement!,
    begin() { boardSeed = undefined; },
    withBoard(commit: (draft: ConstructedBoard) => GameSetupSelection) {
      return async (): Promise<SetupCommit> => {
        const input = preset ?? program.value;
        const title = select.selectedOptions[0].text;
        const seed = boardSeed ??= uniformIndex(2 ** 32);
        if (cached?.input !== input || cached.seed !== seed) {
          cached = { input, seed, result: buildBoard(input, seed) };
        }
        const result = await cached.result;
        return () => {
          if (program.value !== result.source) program.value = result.source;
          if ("error" in result) throw result.error;
          return commit({ board: result.board, source: result.source, seed, title });
        };
      };
    },
  };
}
