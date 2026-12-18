import { mkdtemp, realpath, rm } from "node:fs/promises";
import { join } from "node:path";

/** Keep disposable profiles, databases and test checkpoints under dist/test. */
export async function workDirectory(kind: "browser" | "online" | "models" | "engines") {
  const parent = await realpath(import.meta.dirname);
  const path = await mkdtemp(join(parent, `boards-${kind}-`));
  return {
    path,
    async remove() {
      if (await realpath(path) !== path) throw new Error("Test directory was redirected.");
      await rm(path, { recursive: true, maxRetries: 3 });
    },
  };
}
