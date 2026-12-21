import type { GameId } from "../games/catalog.js";
import type { BoardInfo, BoardPresenter, DisplayPreferences } from "./board/scene.js";
import { boardPresenter as amazons } from "../games/amazons/web/board.js";
import { boardPresenter as checkers } from "../games/checkers/web/board.js";
import { boardPresenter as chess } from "../games/chess/web/board.js";
import { boardPresenter as dots } from "../games/dots/web/board.js";
import { boardPresenter as go } from "../games/go/web/board.js";
import { boardPresenter as gomoku } from "../games/gomoku/web/board.js";
import { boardPresenter as hex } from "../games/hex/web/board.js";
import { boardPresenter as othello } from "../games/othello/web/board.js";
import { boardPresenter as quantumGo } from "../games/quantum-go/web/board.js";

type SelectPresenter = (info: BoardInfo, preferences: DisplayPreferences) => BoardPresenter;

const presenters: Record<GameId, BoardPresenter | SelectPresenter> = {
  amazons,
  checkers,
  chess,
  dots,
  go,
  gomoku,
  hex,
  othello,
  "quantum-go": quantumGo,
};

export function boardPresenter(info: BoardInfo, preferences: DisplayPreferences = {}): BoardPresenter {
  const presenter = presenters[info.id];
  return typeof presenter === "function" ? presenter(info, preferences) : presenter;
}
