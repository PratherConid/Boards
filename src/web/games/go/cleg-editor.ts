import { compileClegBoard } from "../../../core/cleg/index.js";
import { goBoardPresetNames } from "../../../games/go/board-presets.js";
import { withBrowserClegFonts } from "../../cleg-files.js";
import { element } from "../../dom.js";

const defaultPreset = "rect_9_9";

function presetLabel(name: string): string {
  const rectangle = /^rect_(\d+)_(\d+)$/.exec(name);
  return rectangle ? `${rectangle[1]}×${rectangle[2]}` : name.replaceAll("_", " ");
}

export function installClegEditor(changed: () => void) {
  const select = element<HTMLSelectElement>("go-board-preset");
  const program = element<HTMLTextAreaElement>("go-cleg-source");
  select.replaceChildren(new Option("Custom Cleg program", ""),
    ...goBoardPresetNames.map(name => new Option(presetLabel(name), name)));
  select.value = defaultPreset;

  let generation = 0;
  let pendingPreset: Promise<void> | undefined;
  let previewTimer: ReturnType<typeof setTimeout> | undefined;
  let cached: { source: string; board: ReturnType<typeof buildBoard> } | undefined;

  function buildBoard(source: string) {
    return withBrowserClegFonts(() => compileClegBoard(source));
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
    async read() {
      await pendingPreset;
      const source = program.value;
      if (cached?.source !== source) cached = { source, board: buildBoard(source) };
      return cached.board;
    },
    title: () => select.selectedOptions[0].text,
  };
}
