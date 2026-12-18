import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { entries } from "../../ai/node-files.js";
import { kataGo } from "../../games/go/gtp/katago.js";
import { projectRoot } from "../../project-paths.js";
import { childPath, EngineDirectories, installationRoot } from "./directory.js";
import { EngineRegistry, type InstalledEngine } from "./registry.js";

export interface Manifest extends Record<string, unknown> {
  readonly id: string;
  readonly name: string;
  readonly type: string;
}

const drivers = { katago: kataGo };

function readManifest(directory: string): Manifest {
  const raw = JSON.parse(readFileSync(childPath(directory, "engine.json"), "utf8").replace(/^\uFEFF/, ""));
  if (typeof raw?.id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(raw.id)
    || typeof raw.name !== "string" || !raw.name.trim() || typeof raw.type !== "string") {
    throw new Error("An engine needs an ID, a display name and a driver type.");
  }
  if (!Object.hasOwn(drivers, raw.type)) throw new Error("Unknown external engine type.");
  return raw;
}

export function discoverEngines(directory = join(projectRoot, "external_engines")) {
  if (!existsSync(directory)) return new EngineRegistry();
  let dirs: EngineDirectories;
  try {
    dirs = new EngineDirectories(installationRoot(directory));
  } catch (error) {
    console.warn("Cannot open the external engine directory.", error);
    return new EngineRegistry();
  }
  const found: InstalledEngine[] = [];
  for (const entry of entries(dirs.root)) {
    if (!entry.isDirectory()) continue;
    const path = join(dirs.root, entry.name);
    if (!existsSync(join(path, "engine.json"))) continue;
    try {
      const manifest = readManifest(path);
      const install = drivers[manifest.type as keyof typeof drivers];
      found.push(install(dirs, path, manifest));
    } catch (error) {
      console.warn(`Skipping external engine ${entry.name}.`, error);
    }
  }
  return new EngineRegistry(found);
}
