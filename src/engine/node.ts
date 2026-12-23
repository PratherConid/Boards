import { createRequire } from "node:module";
import { join } from "node:path";
import { projectRoot } from "../project-paths.js";
import type { Binding } from "./transport.js";

const addon = createRequire(import.meta.url)("../../engine/boards.node");
export const Engine: new () => Binding = addon.Engine;
export const BoardBuilder: new () => Binding & {
  registerFont(name: string, bytes: Uint8Array): void;
} = addon.BoardBuilder;
export const readModel: (bytes: Uint8Array) => string = addon.readModel;

export interface NativePredictor {
  predict(observation: string): Promise<string>;
  close(): Promise<void>;
}
export function loadPredictor(python: string, device: string, bytes: Uint8Array): Promise<NativePredictor> {
  return addon.loadPredictor(python, join(projectRoot, "training", "serve.py"), device, bytes);
}
