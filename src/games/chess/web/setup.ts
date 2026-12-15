import { element } from "../../../web/dom.js";
import { mountSetupFields, type InstallGameSetup } from "../../../web/setup/fields.js";
import { installBoardConstructor } from "../../../web/setup/cleg-constructor.js";
import { chessBoard, type ChessBoard } from "../board.js";
import { chessDefaults, chessRules, type ChessGameConfig } from "../rules.js";
import { installRuleEditor } from "./rule-editor.js";
import { installStartingPosition } from "../../../web/setup/starting-position.js";
import { fields as markup } from "./setup-fields.js";

function generated(board: ChessBoard, xiangqi: boolean, seed?: number): ChessGameConfig {
  if (xiangqi) return { game: "chess", ...board, opening: "xiangqi" };
  if (seed === undefined) return { game: "chess", ...board };
  return { game: "chess", ...board, seed };
}

export const installChessSetup: InstallGameSetup = (host, changed) => {
  const fields = mountSetupFields(host, markup);
  const defaults = chessDefaults();
  const extensions = installRuleEditor(defaults, changed);
  const editor = installBoardConstructor(fields, { game: "chess", preset: "rect_8_8", source: "rectB(8, 8);" }, changed);
  let fromXiangqi = false;
  const opening = installStartingPosition({
    game: "chess", classify: chessBoard,
    randomize: { control: element<HTMLInputElement>("chess-randomized"), opening: "chess" },
  }, changed);
  const position = element<HTMLTextAreaElement>("setup-fen");
  const whitePalace = element<HTMLInputElement>("chess-palace-white");
  const blackPalace = element<HTMLInputElement>("chess-palace-black");
  const rookCastling = element<HTMLInputElement>("chess-960-castling");
  const checkKing = element<HTMLInputElement>("chess-check-attack-on-king");
  const claim = element<HTMLInputElement>("chess-claim-moves");
  const automatic = element<HTMLInputElement>("chess-automatic-moves");
  checkKing.defaultChecked = defaults.checkAttackOnKing;
  claim.defaultValue = String(defaults.drawLimits.claim);
  automatic.defaultValue = String(defaults.drawLimits.automatic);

  let editing: string | undefined;
  const drafts = new Map<string, { text: string; chess960: boolean; white: string; black: string }>();

  function custom(board: ChessBoard, key: string, priorSeed?: number): ChessGameConfig {
    const labeled = board.variant === "hexagonal" || board.variant === "graph";
    if (editing !== key) {
      const draft = drafts.get(key);
      whitePalace.value = draft?.white ?? "";
      blackPalace.value = draft?.black ?? "";
      if (draft) {
        position.value = draft.text;
        rookCastling.checked = draft.chess960;
      } else {
        // A failed generated opening must never prevent editing a position.
        position.value = "";
        rookCastling.checked = false;
        try {
          const initial = chessRules({
            ...generated(board, fromXiangqi, priorSeed), checkAttackOnKing: checkKing.checked,
          }).resolved;
          if (initial.palaceCenters) {
            [whitePalace.value, blackPalace.value] = initial.palaceCenters;
          }
          position.value = initial.variant === "hexagonal" || initial.variant === "graph" ? initial.position! : initial.fen!;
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
      const format = labeled
        ? "Start with w or b. Enter one piece and vertex label per token."
        : "Enter all six FEN fields, including the side to move and castling rights.";
      element("chess-position-help").textContent = format
        + " Uppercase is White or Red and lowercase is Black. Each side needs exactly one King or General.";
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
    if (editing) drafts.set(editing, {
      text: position.value, chess960: rookCastling.checked, white: whitePalace.value, black: blackPalace.value,
    });
  }

  fields.addEventListener("input", event => {
    if (event.target === position || event.target === whitePalace || event.target === blackPalace) rememberDraft();
    if (event.target instanceof HTMLInputElement || event.target === position) changed(160);
  });
  fields.addEventListener("change", event => {
    if (!(event.target instanceof HTMLInputElement) && event.target !== position) return;
    if (event.target === position || event.target === rookCastling || event.target === whitePalace || event.target === blackPalace) rememberDraft();
    changed();
  });

  return {
    fields,
    previewAfter: editor.programField,
    begin() { editor.begin(); opening.begin(); },
    async read() {
      const { board: graph } = await editor.read();
      const { board, key, name, custom: editingPosition, seed } = opening.read(graph);
      if (!editingPosition) fromXiangqi = name === "xiangqi";
      element("chess-xiangqi-help").hidden = name !== "xiangqi";
      element("chess-wrap-help").hidden = board.variant !== "cylinder";
      element("chess-hex-help").hidden = board.variant !== "hexagonal";
      element("chess-graph-help").hidden = board.variant !== "graph" || fromXiangqi;
      position.disabled = !editingPosition;
      if (!editingPosition) editing = undefined;
      const config = editingPosition ? custom(board, fromXiangqi ? "xiangqi/" + key : key, seed)
        : generated(board, fromXiangqi, seed);
      element("chess-960-help").hidden = config.variant !== "chess960";
      if (!claim.validity.valid || !automatic.validity.valid) throw new Error("Draw limits must be positive whole numbers.");
      const drawLimits = { claim: claim.valueAsNumber, automatic: automatic.valueAsNumber };
      const white = whitePalace.value.trim(), black = blackPalace.value.trim();
      const centers = editingPosition && (white || black) ? { palaceCenters: [white, black] as const } : {};
      return {
        config: { ...config, checkAttackOnKing: checkKing.checked, drawLimits, ...centers, ...extensions() },
      };
    },
  };
};
