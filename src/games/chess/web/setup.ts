import { element } from "../../../web/dom.js";
import { mountSetupFields, type InstallGameSetup } from "../../../web/setup/fields.js";
import { installBoardConstructor } from "../../../web/setup/cleg-constructor.js";
import { chessBoard, type ChessBoard } from "../board.js";
import { chessDefaults, chessRules, type ChessGameConfig } from "../rules.js";
import { programNames } from "../program-names.js";
import { installPrograms } from "../../../web/setup/move-programs.js";
import { installStartingPosition } from "../../../web/setup/starting-position.js";
import { fields as markup } from "./setup-fields.js";

function generated(board: ChessBoard, seed?: number): ChessGameConfig {
  if (seed === undefined) return { game: "chess", ...board };
  if (board.variant === "standard") return { game: "chess", variant: "chess960", number: seed };
  return { game: "chess", ...board, seed };
}

export const installChessSetup: InstallGameSetup = (host, changed) => {
  const fields = mountSetupFields(host, markup);
  const defaults = chessDefaults();
  const programs = installPrograms("chess", programNames, defaults.programs,
    "Define attacks(A,T) for defended cells and pseudoLegalMove(A,T) for moves. Use source(A) for this piece’s starting cells.", changed);
  const editor = installBoardConstructor(fields, { game: "chess", preset: "rect_8_8", source: "rectB(8, 8);" }, changed);
  const number = element<HTMLInputElement>("chess-960-number");
  const opening = installStartingPosition({
    game: "chess", classify: chessBoard, ordinary: () => true,
    numbered: board => board.variant === "standard" ? { input: number, count: 960 } : undefined,
  }, changed);
  const position = element<HTMLTextAreaElement>("setup-fen");
  const rookCastling = element<HTMLInputElement>("chess-960-castling");
  const checkKing = element<HTMLInputElement>("chess-check-attack-on-king");
  const claim = element<HTMLInputElement>("chess-claim-moves");
  const automatic = element<HTMLInputElement>("chess-automatic-moves");
  checkKing.defaultChecked = defaults.checkAttackOnKing;
  claim.defaultValue = String(defaults.drawLimits.claim);
  automatic.defaultValue = String(defaults.drawLimits.automatic);

  let editing: string | undefined;
  const drafts = new Map<string, { text: string; chess960: boolean }>();

  function custom(board: ChessBoard, key: string, priorSeed?: number): ChessGameConfig {
    const labeled = board.variant === "hexagonal" || board.variant === "graph";
    if (editing !== key) {
      const draft = drafts.get(key);
      if (draft) {
        position.value = draft.text;
        rookCastling.checked = draft.chess960;
      } else {
        // A failed generated opening must never prevent editing a position.
        position.value = "";
        rookCastling.checked = false;
        try {
          const initial = chessRules({
            ...generated(board, priorSeed), checkAttackOnKing: checkKing.checked, programs: programs(),
          }).resolved;
          position.value = initial.variant === "hexagonal" || initial.variant === "graph" ? initial.position! : initial.fen!;
          rookCastling.checked = initial.variant === "chess960";
        } catch {
          // Keep the field editable when this board cannot fit the army.
        }
        if (!position.value && board.variant === "graph") {
          const sites = board.board.vertices;
          position.value = `w K${sites[0].label} k${sites[sites.length - 1].label}`;
        }
      }
      position.rows = labeled ? 5 : 3;
      element("chess-position-label").textContent = labeled ? "Position" : "FEN";
      element("chess-position-help").textContent = labeled
        ? "Start with w or b. Enter one piece and vertex label per token. Uppercase pieces are White, lowercase are Black."
        : "Enter all six FEN fields, including the side to move and castling rights.";
      element("chess-castling").hidden = board.variant !== "standard";
      editing = key;
    }
    const text = position.value.trim();
    if (!text) throw new Error("Enter a starting position.");
    if (board.variant === "hexagonal" || board.variant === "graph") return { game: "chess", ...board, position: text };
    if (board.variant === "standard" && rookCastling.checked) return { game: "chess", variant: "chess960", fen: text };
    return { game: "chess", ...board, fen: text };
  }

  function rememberDraft() {
    if (editing) drafts.set(editing, { text: position.value, chess960: rookCastling.checked });
  }

  fields.addEventListener("input", event => {
    if (event.target === position) rememberDraft();
    if (event.target instanceof HTMLInputElement || event.target === position) changed(160);
  });
  fields.addEventListener("change", event => {
    if (!(event.target instanceof HTMLInputElement) && event.target !== position) return;
    if (event.target === position || event.target === rookCastling) rememberDraft();
    changed();
  });

  return {
    fields,
    previewAfter: editor.programField,
    begin() { editor.begin(); opening.begin(); },
    async read() {
      const { board: graph } = await editor.read();
      const { board, key, randomized, custom: editingPosition, seed } = opening.read(graph);
      const numbered = randomized && board.variant === "standard";
      element("chess-wrap-help").hidden = board.variant !== "cylinder";
      element("chess-hex-help").hidden = board.variant !== "hexagonal";
      element("chess-graph-help").hidden = board.variant !== "graph";
      number.disabled = element("chess-960-label").hidden = !numbered;
      position.disabled = !editingPosition;
      if (!editingPosition) editing = undefined;
      const config = editingPosition ? custom(board, key, seed) : generated(board, seed);
      element("chess-960-help").hidden = config.variant !== "chess960";
      if (!claim.validity.valid || !automatic.validity.valid) throw new Error("Draw limits must be positive whole numbers.");
      const drawLimits = { claim: claim.valueAsNumber, automatic: automatic.valueAsNumber };
      const edits = programs();
      const customMoves = Object.keys(edits).length > 0;
      return {
        config: { ...config, checkAttackOnKing: checkKing.checked, drawLimits, programs: edits },
        title: numbered && !customMoves ? `Chess960 · #${number.value}` : undefined,
      };
    },
  };
};
