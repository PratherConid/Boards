// Generated from Rust by npm run generate:views. Edit the Rust definitions.
import type { BoardGraph } from "./board.js";
import type { Id64 } from "./id.js";
import type { Move } from "./move.js";
export const playPuct: Puct = { "mode": "sequential", "coefficient": 1, "logGrowthCoeff": 0.45, "logGrowthBase": 500, "fpuReduction": 0.2, "rootFpuReduction": 0.1, "fpuParentWeightPow": 2 };
export const defaultGoSearchUtility: GoSearchUtility = { "dynamicScoreFraction": 0, "dynamicCenterZeroWeight": 0.2, "dynamicCenterScale": 0.75 };
export const goProfiles = { "colors": ["B", "W"], "kataArea": { "positional": { "friendlyPassOk": false, "hasButton": false, "ko": "POSITIONAL", "scoring": "AREA", "suicide": false, "tax": "NONE", "whiteHandicapBonus": "0" }, "simple": { "friendlyPassOk": false, "hasButton": false, "ko": "SIMPLE", "scoring": "AREA", "suicide": false, "tax": "NONE", "whiteHandicapBonus": "0" }, "situational": { "friendlyPassOk": false, "hasButton": false, "ko": "SITUATIONAL", "scoring": "AREA", "suicide": false, "tax": "NONE", "whiteHandicapBonus": "0" } }, "scoring": { "area": [{ "captures": [[0, 0], [0, 0]], "stones": [1, 0], "territory": [1, 0] }, { "captures": [[0, 0], [0, 0]], "stones": [0, 1], "territory": [0, 1] }], "stone": [{ "captures": [[0, 0], [0, 0]], "stones": [1, 0], "territory": [0, 0] }, { "captures": [[0, 0], [0, 0]], "stones": [0, 1], "territory": [0, 0] }], "territory": [{ "captures": [[0, 1], [0, 1]], "stones": [0, 0], "territory": [1, 0] }, { "captures": [[1, 0], [1, 0]], "stones": [0, 0], "territory": [0, 1] }], "territoryonly": [{ "captures": [[0, 0], [0, 0]], "stones": [0, 0], "territory": [1, 0] }, { "captures": [[0, 0], [0, 0]], "stones": [0, 0], "territory": [0, 1] }] } } as const;
export const chessPieceNames = ["pawn", "knight", "bishop", "rook", "queen", "king", "cannon", "elephant", "horse", "general", "advisor", "chariot", "soldier"] as const;
export const chessProgramNames = ["base_definitions", ...chessPieceNames] as const;
type ChessPieceName = typeof chessPieceNames[number];
type ChessProgramName = typeof chessProgramNames[number];
export type ActionOption = {
    readonly action: number;
    readonly id: string;
    readonly label: string;
};
export type ActionView = {
    readonly vertices: ReadonlyArray<number>;
    readonly options: ReadonlyArray<ActionOption>;
    readonly finish: number;
    /**
     * What Finish submits at this prefix, or null when it is unavailable.
     */
    readonly finishKind: FinishKind | null;
    readonly hint?: string;
};
export type BoardView = {
    readonly pieces: ReadonlyArray<PieceView | null>;
    readonly scores?: ReadonlyArray<number>;
    readonly seatColors?: ReadonlyArray<number>;
    readonly notice?: string;
    readonly highlighted?: ReadonlyArray<number>;
} & ({
    readonly "game": "amazons";
} | {
    readonly "game": "checkers";
} | {
    readonly "game": "chess";
} | {
    readonly "game": "dots";
    readonly "details": DotsView;
} | {
    readonly "game": "go";
    readonly "details": GoView;
} | {
    readonly "game": "gomoku";
} | {
    readonly "game": "hex";
} | {
    readonly "game": "othello";
} | {
    readonly "game": "quantum-go";
    readonly "details": GoScoringView;
});
export type ChanceOutcome = {
    readonly id: string;
    readonly label: string;
    readonly weight: number;
};
export type ChessMetadata = {
    readonly programs: Readonly<Record<ChessProgramName, string>>;
    readonly pieceSymbols: Readonly<Record<ChessPieceName, string>>;
    readonly rectangle?: ChessRectangle;
};
export type ChessRectangle = {
    readonly width: number;
    readonly height: number;
    readonly river: number;
    readonly palaceDiagonals: ReadonlyArray<[
        number,
        number
    ]>;
};
export type ClaimedFace = {
    readonly vertices: ReadonlyArray<number>;
    readonly color: number;
};
export type ColorCount = {
    readonly stones: number;
    readonly territory: number;
};
export type ColorScoring = {
    readonly territory: ReadonlyArray<number>;
    readonly stones: ReadonlyArray<number>;
    /**
     * Rows select the capturing seat. Columns select the seat receiving points.
     */
    readonly captures: ReadonlyArray<ReadonlyArray<number>>;
};
export type DotsView = {
    readonly edgeColors: ReadonlyArray<number | null>;
    readonly faces: ReadonlyArray<ClaimedFace>;
};
export type EvaluatorInfo = {
    readonly id: string;
    readonly label: string;
    readonly encoder?: string;
};
export type ExternalScoring = "area" | "territory" | "stone" | "territoryonly";
export type Features = {
    readonly preview: boolean;
    readonly notation: boolean;
    readonly retained: boolean;
    readonly draw: boolean;
};
export type FinishKind = "move" | "pass";
export type GameMetadata = ChessMetadata | GoMetadata | null;
export type GameResult = {
    readonly kind: Termination;
    /**
     * Winning seat indices. A draw or solo resignation has no winner.
     */
    readonly winners: ReadonlyArray<number>;
    /**
     * Display text only.
     */
    readonly reason: string;
    readonly margin?: number;
};
export type GoGrid = {
    readonly width: number;
    readonly height: number;
    readonly points: ReadonlyArray<string>;
    readonly ownershipIndex: ReadonlyArray<number>;
    readonly initial: ReadonlyArray<[
        string,
        string
    ]>;
};
export type GoMetadata = {
    readonly standard: {
        readonly Ok: StandardGo;
    } | {
        readonly Err: string;
    };
};
export type GoScoringMethod = "area" | "territory" | "stone" | "territoryonly" | "captureonly";
export type GoScoringRequest = {
    readonly method: GoScoringMethod;
    readonly seatCount: number;
    /**
     * Indexed by stone color, then seat.
     */
    readonly owners: ReadonlyArray<ReadonlyArray<boolean>>;
};
export type GoScoringView = {
    /**
     * Stones removed, indexed first by color and then by capturing seat.
     */
    readonly captures: ReadonlyArray<ReadonlyArray<number>>;
    /**
     * Stone number at each owned empty vertex, zero elsewhere.
     */
    readonly territory: ReadonlyArray<number>;
};
export type GoSearchUtility = {
    readonly dynamicScoreFraction: number;
    readonly dynamicCenterZeroWeight: number;
    readonly dynamicCenterScale: number;
};
export type GoView = {
    /**
     * Indexed by stone color, independently of the scoring weights.
     */
    readonly counts: ReadonlyArray<ColorCount>;
    /**
     * Cumulative placements by color and seat, including captured stones.
     */
    readonly placements: ReadonlyArray<ReadonlyArray<number>>;
    readonly totals: ReadonlyArray<number>;
    /**
     * Whether each color has a legal placement anywhere on this turn.
     */
    readonly playable: ReadonlyArray<boolean>;
    /**
     * Stones removed, indexed first by color and then by capturing seat.
     */
    readonly captures: ReadonlyArray<ReadonlyArray<number>>;
    /**
     * Stone number at each owned empty vertex, zero elsewhere.
     */
    readonly territory: ReadonlyArray<number>;
};
export type Initialization<Resolved> = {
    readonly root: StoredPosition;
    readonly resolved: Resolved;
    readonly metadata: GameMetadata;
    readonly samplers: ReadonlyArray<string>;
    readonly evaluators: ReadonlyArray<EvaluatorInfo>;
    readonly searchControl: SearchControl | null;
    readonly id: BoardView["game"];
    readonly title: string;
    readonly version: number;
    readonly board: BoardGraph;
    readonly seats: ReadonlyArray<string>;
    readonly colors: ReadonlyArray<string>;
    readonly palette: ReadonlyArray<MoveOption>;
    readonly features: Features;
    readonly markers: ReadonlyArray<VertexMarker>;
    readonly settings: ReadonlyArray<Setting>;
};
export type KoRule = "simple" | "positional" | "situational";
export type ModelTarget = {
    readonly game: string;
    readonly rulesRevision: number;
    readonly encoder: string;
    readonly gameConfigMatcher: object;
};
export type MoveChoice = {
    readonly move: Move;
    readonly label: string;
    readonly selections: ReadonlyArray<number>;
};
export type MoveOption = {
    readonly id: string;
    readonly label: string;
};
export type PieceView = {
    readonly kind: string;
    readonly color: number;
    readonly label?: string;
    /**
     * Short glyph for a game-defined piece without built-in artwork.
     */
    readonly symbol?: string;
    /**
     * A legal selection can capture this piece even if it lands elsewhere.
     */
    readonly captureTarget?: boolean;
};
export type PlayerSearch<U> = {
    readonly puct: Puct;
    readonly utility: U;
};
export type PositionStatus = {
    readonly "kind": "decision";
    readonly actor: number;
} | {
    readonly "kind": "forced";
    readonly actor: number;
    readonly choice: MoveChoice;
} | {
    readonly "kind": "chance";
    readonly outcomes: ReadonlyArray<ChanceOutcome>;
} | {
    readonly "kind": "terminal";
    readonly result: GameResult;
};
export type Prediction = {
    readonly sites: ReadonlyArray<number>;
    readonly extras: ReadonlyArray<number>;
    readonly pairwiseAhead?: ReadonlyArray<number>;
    readonly scoreMarginDistribution?: ReadonlyArray<number>;
    readonly scores?: ReadonlyArray<number>;
};
export type Puct = {
    readonly mode: PuctMode;
    readonly coefficient: number;
    readonly logGrowthCoeff: number;
    readonly logGrowthBase: number;
    readonly fpuReduction: number;
    readonly rootFpuReduction: number;
    readonly fpuParentWeightPow: number;
};
export type PuctMode = "flat" | "sequential";
export type SearchControl = "scoreCenter";
export type Setting = {
    readonly label: string;
    readonly value: string;
};
export type StandardGo = {
    readonly ko: KoRule;
    readonly suicide: boolean;
    readonly scoring: ExternalScoring;
    readonly komi: number;
    readonly first: string;
    readonly grid: {
        readonly Ok: GoGrid;
    } | {
        readonly Err: string;
    };
};
export type StoredPosition = {
    readonly handle: Id64;
    readonly checkpoint: Id64;
    readonly status: PositionStatus;
    readonly ply: number;
    readonly resigned: ReadonlyArray<number>;
};
export const terminationKinds = ["goal", "checkmate", "king-capture", "stalemate", "dead-position", "no-moves", "board-full", "passes", "score", "move-limit", "repetition", "claim", "agreement", "resignation", "timeout", "forfeit", "recorded"] as const;
export type Termination = typeof terminationKinds[number];
export type VertexMarker = {
    readonly vertices: ReadonlyArray<number>;
    readonly color: number;
    readonly label: string;
};
