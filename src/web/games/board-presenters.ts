import type { GameConfig } from "../../games/catalog.js";
import type { BoardPresenter } from "../board/scene.js";
import { presentAmazons } from "./amazons/board.js";
import { presentCheckers } from "./checkers/board.js";
import { presentChess } from "./chess/board.js";
import { presentDots } from "./dots/board.js";
import { presentGo } from "./go/board.js";
import { presentGomoku } from "./gomoku/board.js";
import { presentHex } from "./hex/board.js";
import { presentOthello } from "./othello/board.js";
import { presentQuantumGo } from "./quantum-go/board.js";

const presenters: Record<GameConfig["game"], BoardPresenter> = {
  amazons: { prepare: presentAmazons },
  checkers: { prepare: presentCheckers },
  chess: { prepare: presentChess },
  dots: { prepare: presentDots, editableProjection: true },
  go: { prepare: presentGo, editableProjection: true },
  gomoku: { prepare: presentGomoku, editableProjection: true },
  hex: { prepare: presentHex },
  othello: { prepare: presentOthello },
  "quantum-go": { prepare: presentQuantumGo, editableProjection: true },
};

export function boardPresenter(id: string): BoardPresenter {
  if (!Object.hasOwn(presenters, id)) throw new Error(`No board presenter for ${id}.`);
  return presenters[id as GameConfig["game"]];
}
