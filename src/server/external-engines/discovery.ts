import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { entries } from "../../ai/node-files.js";
import type { ExternalId } from "../../ai/external.js";
import { installUci } from "../../games/chess/uci/installation.js";
import { installGtp } from "../../games/go/gtp/installation.js";
import { projectRoot } from "../../project-paths.js";
import { childPath, EngineDirectories, installationRoot } from "./directory.js";
import { readProgram, type EngineProgram } from "./program.js";
import { EngineRegistry, type Installation, type InstalledEngine } from "./registry.js";

const protocols = { gtp: installGtp, uci: installUci } satisfies {
  [Id in ExternalId]: (program: EngineProgram, capabilities: unknown) => Installation<Id>;
};

function install(dirs: EngineDirectories, directory: string): InstalledEngine {
  const raw = JSON.parse(readFileSync(childPath(directory, "engine.json"), "utf8").replace(/^\uFEFF/, ""));
  if (typeof raw?.protocol !== "string" || !Object.hasOwn(protocols, raw.protocol)) {
    throw new Error("Unknown external engine protocol.");
  }
  const { protocol, capabilities, ...program } = raw;
  const register = protocols[protocol as keyof typeof protocols];
  return register(readProgram(dirs, directory, program), capabilities);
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
      found.push(install(dirs, path));
    } catch (error) {
      console.warn(`Skipping external engine ${entry.name}.`, error);
    }
  }
  return new EngineRegistry(found);
}
