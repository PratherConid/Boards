import { inspectModel } from "#engine";
import type { Checkpoint } from "./evaluators.js";

/** The same native or WASM reader checks the ONNX interface and hashes the
 * complete file. No game instance, network session or dummy board is needed. */
export function readCheckpoint(bytes: Uint8Array, filename: string): Checkpoint {
  const name = filename.replace(/\.onnx$/i, "").trim();
  if (!name || !/\.onnx$/i.test(filename)) throw new Error("Choose a named Boards ONNX model.");
  const result = JSON.parse(inspectModel(bytes)) as { Ok: Omit<Checkpoint, "bytes" | "name"> } | { Err: string };
  if ("Err" in result) throw new Error(result.Err);
  return { ...result.Ok, bytes, name };
}
