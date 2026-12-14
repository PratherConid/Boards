import type { GameConfig, OpenGame, SavedGame } from "./catalog.js";

export interface RecordFormat {
  readonly extension: string;
  read(source: string, title: string): SavedGame;
  readonly export?: {
    readonly label: string;
    canWrite(game: OpenGame, config: GameConfig): boolean;
    write(game: OpenGame, header: Pick<SavedGame, "config" | "title" | "head">, players?: readonly (string | null)[]): string;
  };
}
