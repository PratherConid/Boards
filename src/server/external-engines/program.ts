import type { ExternalTurn, ProgramInfo } from "../../ai/external.js";
import { manifestFields } from "../../ai/manifest.js";
import type { EngineDirectories } from "./directory.js";
import type { Launch } from "./process.js";

export interface EngineProgram {
  readonly info: ProgramInfo;
  launch(modelId?: string): Launch;
}

/** Key a warm process by its complete startup selection. Protocol settings
 * sent during replay can change without starting a second process. */
export function programLaunch(program: EngineProgram, turn: ExternalTurn, options: readonly string[] = []) {
  const { algorithm, modelId } = turn.settings;
  return {
    key: JSON.stringify([turn.game, algorithm, program.info.id, modelId, options]),
    launch() {
      const base = program.launch(modelId);
      return { ...base, args: [...base.args, ...options] };
    },
  };
}

function modelFiles(dirs: EngineDirectories, input: unknown) {
  const { directory, extensions } = manifestFields(input, ["directory", "extensions"], "engine model directory");
  if (!Array.isArray(extensions) || !extensions.length ||
    extensions.some(ext => typeof ext !== "string" || !/^\.[A-Za-z0-9._-]+$/.test(ext))) {
    throw new Error("Expected model file extensions such as .bin.gz.");
  }
  const suffixes = extensions.map(ext => ext.toLowerCase());
  return dirs.models(directory, name => suffixes.some(ext => name.toLowerCase().endsWith(ext)));
}

/** Only the administrator supplies arguments. Resource placeholders expand
 * to verified local paths in a single argv entry. No shell is involved. */
export function readProgram(dirs: EngineDirectories, directory: string, input: unknown): EngineProgram {
  const keys = ["id", "name", "executable", "args", "config", "models"];
  const manifest = manifestFields(input, keys, "engine manifest");
  const { id, name, args = [] } = manifest;
  if (typeof id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id) || typeof name !== "string" || !name.trim()) {
    throw new Error("An engine needs an ID and a display name.");
  }
  if (!Array.isArray(args) || args.some(arg => typeof arg !== "string" || /[\0\r\n]/.test(arg))) {
    throw new Error("Engine args must be an array of single-line strings.");
  }
  const argv: string[] = args;
  for (const [token, key] of [["{model}", "models"], ["{config}", "config"]]) {
    if (argv.some(arg => arg.includes(token)) !== (manifest[key] !== undefined)) {
      throw new Error(`Declare ${key} and its ${token} argument together.`);
    }
  }
  const executable = dirs.file(directory, manifest.executable, "execute");
  const config = manifest.config === undefined ? undefined : dirs.file(directory, manifest.config, "read");
  const localFiles = config ? [executable, config] : [executable];
  const files = manifest.models === undefined ? undefined : modelFiles(dirs, manifest.models);
  const models = files && Array.from(files.values(), ({ id, name }) => ({ id, name }));
  return {
    info: { id, name, models },
    launch(modelId) {
      const model = modelId === undefined ? undefined : files?.get(modelId);
      if ((files || modelId !== undefined) && !model) throw new Error("The selected engine model is unavailable.");
      dirs.verify(...(model ? [...localFiles, model] : localFiles));
      const args = argv.map(arg => arg.replace(/\{config\}|\{model\}/g, token => {
        const file = token === "{config}" ? config : model;
        if (!file) throw new Error("Missing launch resource.");
        return file.path;
      }));
      return { executable: executable.path, cwd: directory, args };
    },
  };
}
