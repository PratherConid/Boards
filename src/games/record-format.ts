import type { OpenGame, SavedGame } from "./catalog.js";

export interface RecordFormat {
  readonly extension: string;
  read(source: string, title: string): SavedGame;
  readonly export?: {
    readonly label: string;
    canWrite(game: OpenGame): boolean;
    write(game: OpenGame, header: Pick<SavedGame, "title" | "head">, players?: readonly (string | null)[]): string;
  };
}
