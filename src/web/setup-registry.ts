import type { GameConfig } from "../games/catalog.js";
import { installAmazonsSetup } from "../games/amazons/web/setup.js";
import { installCheckersSetup } from "../games/checkers/web/setup.js";
import { installChessSetup } from "../games/chess/web/setup.js";
import { installDotsSetup } from "../games/dots/web/setup.js";
import { installGoSetup } from "../games/go/web/setup.js";
import { installGomokuSetup } from "../games/gomoku/web/setup.js";
import { installHexSetup } from "../games/hex/web/setup.js";
import { installOthelloSetup } from "../games/othello/web/setup.js";
import { installQuantumSetup } from "../games/quantum-go/web/setup.js";
import type { InstallGameSetup } from "./setup/fields.js";

export const gameSetups = {
  chess: { title: "Chess", install: installChessSetup },
  go: { title: "Go", install: installGoSetup },
  checkers: { title: "Checkers", install: installCheckersSetup },
  othello: { title: "Othello", install: installOthelloSetup },
  gomoku: { title: "Gomoku", install: installGomokuSetup },
  hex: { title: "Hex", install: installHexSetup },
  dots: { title: "Dots and Boxes", install: installDotsSetup },
  "quantum-go": { title: "Quantum Go", install: installQuantumSetup },
  amazons: { title: "Amazons", install: installAmazonsSetup },
} satisfies Record<GameConfig["game"], { title: string; install: InstallGameSetup }>;
