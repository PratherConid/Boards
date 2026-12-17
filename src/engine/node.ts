import { createRequire } from "node:module";

interface Binding {
  request(input: string): string;
}

const addon = createRequire(import.meta.url)("../../engine/boards.node");
export const Engine: new () => Binding = addon.Engine;
export const BoardBuilder: new () => Binding & {
  registerFont(name: string, bytes: Uint8Array): void;
} = addon.BoardBuilder;
export const inspectModel: (bytes: Uint8Array) => string = addon.inspectModel;
export const checkEmbedding: (grid: string, positions: string) => string | null = addon.checkEmbedding;
