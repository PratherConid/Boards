import { readdirSync } from "node:fs";
import { join } from "node:path";

export function entries(directory: string) {
  try {
    return readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, "en"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("Cannot read AI directory.", error);
    return [];
  }
}

/** Regular files only. In particular, never descend into directory links. */
export function* regularFiles(directory: string): Generator<string> {
  for (const entry of entries(directory)) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) yield* regularFiles(path);
    else if (entry.isFile()) yield path;
  }
}
