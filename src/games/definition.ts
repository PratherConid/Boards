import type { BoardView, ChessMetadata, GameMetadata, GoMetadata } from "../core/views.generated.js";
import type { AmazonsDefinition, AmazonsGameConfig } from "./amazons/rules.js";
import type { CheckersGameConfig } from "./checkers/rules.js";
import type { ChessDefinition, ChessGameConfig } from "./chess/rules.js";
import type { DotsDefinition, DotsGameConfig } from "./dots/board.js";
import type { GoDefinition, GoGameConfig } from "./go/config.js";
import type { GomokuGameConfig } from "./gomoku/rules.js";
import type { HexGameConfig } from "./hex/rules.js";
import type { OthelloGameConfig } from "./othello/rules.js";
import type { QuantumDefinition, QuantumGoGameConfig } from "./quantum-go/rules.js";

/** A resolved opening is always a valid request. Games whose only inputs
 * are optional settings simply fill them all in. */
type Game<
  Request extends { readonly game: GameId },
  Definition extends Request = Required<Request>,
  Metadata extends GameMetadata = null,
> = {
  request: Request;
  resolved: Definition;
  metadata: Metadata;
};

export type Games =
  | Game<AmazonsGameConfig, AmazonsDefinition>
  | Game<CheckersGameConfig>
  | Game<ChessGameConfig, ChessDefinition, ChessMetadata>
  | Game<DotsGameConfig, DotsDefinition>
  | Game<GoGameConfig, GoDefinition, GoMetadata>
  | Game<GomokuGameConfig>
  | Game<HexGameConfig>
  | Game<OthelloGameConfig>
  | Game<QuantumGoGameConfig, QuantumDefinition>;

type ById = { [G in Games as G["request"]["game"]]: G };
export type GameId = BoardView["game"];
export type GameRequest<Id extends GameId = GameId> = ById[Id]["request"] & { readonly game: Id };
export type GameDefinition<Id extends GameId = GameId> = ById[Id]["resolved"];
export type GameDetails<Id extends GameId> = {
  readonly id: Id;
  readonly resolved: GameDefinition<Id>;
  readonly metadata: ById[Id]["metadata"];
};
