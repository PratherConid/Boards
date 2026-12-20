import { createRequire } from "node:module";
import type { Binding } from "./transport.js";

const addon = createRequire(import.meta.url)("../../engine/boards.node");
export const Engine: new () => Binding = addon.Engine;
export const BoardBuilder: new () => Binding & {
  registerFont(name: string, bytes: Uint8Array): void;
} = addon.BoardBuilder;
export const readModel: (bytes: Uint8Array) => string = addon.readModel;
