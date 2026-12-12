import type { EmbeddedGraph } from "../../../core/board.js";
import { selectClegFaces } from "../../../core/cleg/index.js";
import { element } from "../../../web/dom.js";
import { mountSetupFields, type InstallGameSetup } from "../../../web/setup/fields.js";
import { installBoardConstructor } from "../../../web/setup/cleg-constructor.js";
import { dotsDefaults } from "../board.js";

const fields = `
  <fieldset class="shape-selector">
    <legend>Shape Selector</legend>
    <label>Cleg selector
      <textarea id="dots-shape-selector" class="code-input" rows="2" spellcheck="false"
        aria-describedby="dots-shape-help">${dotsDefaults.selector}</textarea>
    </label>
    <p id="dots-shape-help" class="panel-note">Use <code>(all quad)</code> for all quadrilaterals or <code>(all tri)</code> for all triangles.</p>
  </fieldset>
`;

export const installDotsSetup: InstallGameSetup = (host, changed) => {
  const panel = mountSetupFields(host, fields);
  const constructor = installBoardConstructor(panel, { game: "dots", preset: dotsDefaults.preset, source: dotsDefaults.source }, changed);
  const selector = element<HTMLTextAreaElement>("dots-shape-selector");
  let selection: { board: EmbeddedGraph; source: string; faces: ReturnType<typeof selectClegFaces> } | undefined;
  selector.addEventListener("change", () => changed());
  return {
    fields: panel,
    begin: constructor.begin,
    async read() {
      const { board, seed } = await constructor.read();
      const source = selector.value;
      if (selection?.board !== board || selection.source !== source) {
        const faces = selectClegFaces(board, source, seed);
        if (!faces.length) throw new Error("The shape selector found no claimable faces on this board.");
        selection = { board, source, faces };
      }
      const { faces } = selection;
      return { config: { game: "dots", board, faces }, previewDetail: `${faces.length} claimable ${faces.length === 1 ? "shape" : "shapes"}` };
    },
  };
};
