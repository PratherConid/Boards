import { mkdtemp, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { outputPath } from "../src/project-paths.js";

/** Keep disposable profiles, databases and test checkpoints under dist/test. */
export async function workDirectory(kind: "browser" | "online" | "models" | "engines") {
  const path = await mkdtemp(outputPath(join(import.meta.dirname, `boards-${kind}-`)));
  return {
    path,
    async remove() {
      if (await realpath(path) !== path) throw new Error("Test directory was redirected.");
      await rm(path, { recursive: true, maxRetries: 3 });
    },
  };
}
