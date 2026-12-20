import { existsSync, lstatSync, readdirSync, realpathSync, statSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

// The build runs this file directly. The terminal and server load it from dist.
export const projectRoot = dirname(realpathSync.native(findPackageJSON(import.meta.url)!));

function escapes(local: string) {
  return isAbsolute(local) || local.split(sep)[0] === "..";
}

function inside(path: string) {
  const local = relative(projectRoot, path);
  if (!local || escapes(local)) {
    throw new Error(`Write path must be inside Boards: ${path}`);
  }
  return local;
}

/** Pass the returned path to the writer. Check existing links before creating
 * any missing suffix. A dangling link must never look like a missing file. */
export function outputPath(path: string): string {
  if (!path || path.includes("\0")) throw new Error("Expected an output path inside Boards.");
  const parts = inside(resolve(path)).split(sep);
  let target = projectRoot;
  for (const part of parts) {
    if (process.platform === "win32" && /[. ]$|:|^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part)) {
      throw new Error(`Invalid Windows output path: ${path}`);
    }
    target = join(target, part);
    const entry = lstatSync(target, { throwIfNoEntry: false });
    if (entry?.isSymbolicLink()) {
      target = realpathSync.native(target);
      inside(target);
    }
  }
  const existing = statSync(target, { throwIfNoEntry: false });
  if (existing?.isFile() && existing.nlink > 1) throw new Error(`Refusing to write through a hard link: ${path}`);
  return target;
}

/** Compilers choose their own file names. Check their directories before
 * starting a tool, without descending into redirected directory trees. */
export function outputDirectory(path: string): string {
  const root = outputPath(path);
  // Cargo and rustup link multiple names to one artifact. All of those
  // names must be accounted for within this output directory.
  const links = new Map<string, bigint>();
  function check(directory: string) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const child = join(directory, entry.name);
      if (entry.isSymbolicLink()) {
        if (escapes(relative(root, realpathSync.native(child)))) throw new Error(`External link in build outputs: ${child}`);
      } else if (entry.isDirectory()) check(child);
      else {
        const { dev, ino, nlink } = lstatSync(child, { bigint: true });
        if (nlink === 1n) continue;
        const key = `${dev}:${ino}`;
        const left = (links.get(key) ?? nlink) - 1n;
        if (left) links.set(key, left);
        else links.delete(key);
      }
    }
  }
  if (existsSync(root)) check(root);
  if (links.size) throw new Error(`External hard link in build outputs: ${path}`);
  return root;
}
