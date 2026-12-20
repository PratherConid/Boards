import { chessPieceNames, chessProgramNames } from "../../core/views.generated.js";

export { chessPieceNames as pieceNames, chessProgramNames as programNames };

export function programFile(name: typeof chessProgramNames[number]): string {
  return (name === "chariot" ? "rook" : name) + ".dl";
}
