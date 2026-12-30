import { readModel } from "#engine";
import { readReply } from "../engine/transport.js";
import type { Checkpoint } from "./types.js";

/** The same native or WASM reader checks the ONNX interface and hashes the
 * complete file. No game instance, network session or dummy board is needed. */
export function readCheckpoint(bytes: Uint8Array, filename: string): Checkpoint {
  const name = filename.replace(/\.onnx$/i, "").trim();
  if (!name || !/\.onnx$/i.test(filename)) throw new Error("Choose a named Boards ONNX model.");
  const result = readReply<Omit<Checkpoint, "bytes" | "name">>(readModel(bytes));
  return { ...result, bytes, name };
}
