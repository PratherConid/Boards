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
export const goScoring: (request: string) => string = addon.goScoring;

export interface NativePredictor {
  predict(observation: string): Promise<string>;
}
export interface NativeInference {
  readonly running: boolean;
  /** Replace an idle slot, releasing its previous weights first. */
  load(slot: number, bytes: Uint8Array): Promise<NativePredictor>;
  close(): Promise<void>;
}
export function startInference(python: string, device: string, concurrency: number): Promise<NativeInference> {
  return addon.startInference(python, join(projectRoot, "training", "server.py"), device, concurrency);
}
