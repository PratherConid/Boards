import type { GameConfig } from "../../games/catalog.js";
import { installCheckersSetup } from "./checkers/setup.js";
import { installChessSetup } from "./chess/setup.js";
import { installDotsSetup } from "./dots/setup.js";
import { installGoSetup } from "./go/setup.js";
import { installGomokuSetup } from "./gomoku/setup.js";
import { installHexSetup } from "./hex/setup.js";
import { installOthelloSetup } from "./othello/setup.js";
import { installQuantumSetup } from "./quantum-go/setup.js";
import type { InstallGameSetup } from "./setup-fields.js";

export const gameSetups = {
  chess: { title: "Chess", install: installChessSetup },
  go: { title: "Go", install: installGoSetup },
  checkers: { title: "Checkers", install: installCheckersSetup },
  othello: { title: "Othello", install: installOthelloSetup },
  gomoku: { title: "Gomoku", install: installGomokuSetup },
  hex: { title: "Hex", install: installHexSetup },
  dots: { title: "Dots and Boxes", install: installDotsSetup },
  "quantum-go": { title: "Quantum Go", install: installQuantumSetup },
  amazons: { title: "Amazons", install: () => ({ read: () => ({ config: { game: "amazons" } }) }) },
} satisfies Record<GameConfig["game"], { title: string; install: InstallGameSetup }>;
