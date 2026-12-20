import type { AmazonsDefinition, AmazonsGameConfig } from "./amazons/rules.js";
import type { CheckersGameConfig } from "./checkers/rules.js";
import type { ChessDefinition, ChessGameConfig, ChessMetadata } from "./chess/rules.js";
import type { DotsDefinition, DotsGameConfig, DotsView } from "./dots/board.js";
import type { GoDefinition, GoGameConfig } from "./go/config.js";
import type { GoView } from "./go/rules.js";
import type { GomokuGameConfig } from "./gomoku/rules.js";
import type { HexGameConfig } from "./hex/rules.js";
import type { OthelloGameConfig } from "./othello/rules.js";
import type { QuantumDefinition, QuantumGoGameConfig, QuantumGoView } from "./quantum-go/rules.js";

/** A resolved opening is always a valid request. Games whose only inputs
 * are optional settings simply fill them all in. */
type Game<Request extends { readonly game: string }, Definition extends Request = Required<Request>> = {
  request: Request;
  resolved: Definition;
  metadata: object;
  view: Pick<Request, "game">;
};

export type Games =
  | Game<AmazonsGameConfig, AmazonsDefinition>
  | Game<CheckersGameConfig>
  | (Game<ChessGameConfig, ChessDefinition> & { metadata: ChessMetadata })
  | (Game<DotsGameConfig, DotsDefinition> & { view: DotsView })
  | (Game<GoGameConfig, GoDefinition> & { view: GoView })
  | Game<GomokuGameConfig>
  | Game<HexGameConfig>
  | Game<OthelloGameConfig>
  | (Game<QuantumGoGameConfig, QuantumDefinition> & { view: QuantumGoView });

type ById = { [G in Games as G["request"]["game"]]: G };
export type GameId = keyof ById;
export type GameRequest<Id extends GameId = GameId> = ById[Id]["request"] & { readonly game: Id };
export type GameDefinition<Id extends GameId = GameId> = ById[Id]["resolved"];
export type GameDetails<Id extends GameId> = {
  readonly id: Id;
  readonly resolved: GameDefinition<Id>;
} & ById[Id]["metadata"];
