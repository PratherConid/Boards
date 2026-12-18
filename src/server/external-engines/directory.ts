import { createHash } from "node:crypto";
import { accessSync, closeSync, constants, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { regularFiles } from "../../ai/node-files.js";
import { projectRoot } from "../../project-paths.js";

/** Both engine-local files and shared resource directories are administrator
 * choices. Resolve each component without following symlinks or junctions. */
export function childPath(root: string, path: unknown, directory = false) {
  if (typeof path !== "string" || isAbsolute(path) || /[:\0\r\n]/.test(path)) throw new Error("Expected a relative engine path.");
  let target = root;
  for (const part of path.split(/[\\/]/)) {
    if (!part || part === "." || part === "..") throw new Error("Invalid engine path component.");
    target = join(target, part);
    if (lstatSync(target).isSymbolicLink()) throw new Error("Engine paths cannot follow links.");
  }
  const info = lstatSync(target);
  if (directory ? !info.isDirectory() : !info.isFile()) throw new Error("Unexpected external engine file type.");
  return target;
}

export function installationRoot(directory: string) {
  const path = relative(resolve(projectRoot), resolve(directory));
  if (!path || isAbsolute(path) || path.split(sep)[0] === "..") throw new Error("Install external engines inside Boards.");
  return childPath(realpathSync(projectRoot), path, true);
}

function digest(path: string) {
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(256 * 1024);
  const fd = openSync(path, "r");
  try {
    for (;;) {
      const count = readSync(fd, buffer);
      if (!count) return hash.digest("hex");
      hash.update(buffer.subarray(0, count));
    }
  } finally { closeSync(fd); }
}

function snapshot(path: string) {
  const { ino, size, mtimeMs } = lstatSync(path);
  return { path, ino, size, mtimeMs };
}

type InstalledFile = ReturnType<typeof snapshot>;

interface ModelFile extends InstalledFile {
  readonly id: string;
  readonly name: string;
}

/** Shared directories are indexed once per startup, even with multiple backends. */
export class EngineDirectories {
  private readonly files = new Map<string, ModelFile>();

  constructor(readonly root: string) {}

  file(directory: string, name: unknown, mode: "read" | "execute") {
    const path = childPath(directory, name);
    if (mode === "execute" && process.platform === "win32" && !path.toLowerCase().endsWith(".exe")) {
      throw new Error("Expected a Windows executable.");
    }
    accessSync(path, mode === "execute" ? constants.X_OK : constants.R_OK);
    return snapshot(path);
  }

  /** Discovery can precede a cold launch by hours. Recheck the whole path,
   * including the root, before using the original installation and model IDs. */
  verify(...files: InstalledFile[]) {
    const root = installationRoot(this.root);
    for (const file of files) {
      const current = snapshot(childPath(root, relative(root, file.path)));
      if (file.ino !== current.ino || file.size !== current.size || file.mtimeMs !== current.mtimeMs) {
        throw new Error("An external engine file changed. Restart the server to refresh the installed engines.");
      }
    }
  }

  models(directory: unknown, accepts: (name: string) => boolean) {
    const models = new Map<string, ModelFile>();
    for (const path of regularFiles(childPath(this.root, directory, true))) {
      const name = basename(path);
      if (!accepts(name)) continue;
      try {
        let file = this.files.get(path);
        if (!file) {
          const info = snapshot(path);
          if (!info.size) throw new Error("Empty model file.");
          file = { id: digest(path), name, ...info };
          this.files.set(path, file);
        }
        if (!models.has(file.id)) models.set(file.id, file);
      } catch (error) {
        console.warn(`Skipping external model ${name}.`, error);
      }
    }
    return models;
  }
}
