import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { outputDirectory, outputPath, projectRoot } from "../src/project-paths.ts";

const windows = process.platform === "win32";
const testing = process.argv.includes("--test");
const generatingViews = process.argv.includes("--views");
process.chdir(projectRoot);
const target = "wasm32-unknown-unknown";
// rust-analyzer keeps proc-macro DLLs open in target/debug on Windows.
const dir = outputDirectory(process.env.CARGO_TARGET_DIR ?? (testing || generatingViews ? "target/tests" : "target"));
process.env.CARGO_TARGET_DIR = dir;
if (process.env.CARGO_BUILD_BUILD_DIR) {
  process.env.CARGO_BUILD_BUILD_DIR = outputDirectory(process.env.CARGO_BUILD_BUILD_DIR);
}
const cargo = outputDirectory(".rust/cargo");
process.env.CARGO_HOME = cargo;
if (existsSync(join(cargo, "bin", windows ? "rustup.exe" : "rustup"))) {
  process.env.RUSTUP_HOME = outputPath(".rust/rustup");
  process.env.PATH = join(cargo, "bin") + delimiter + process.env.PATH;
}

if (!testing && !generatingViews) {
  for (const name of ["engine", "src", "test", "browser"]) outputDirectory(join("dist", name));
}
const temp = outputDirectory(".rust/build-tmp");
mkdirSync(temp, { recursive: true });
Object.assign(process.env, { TEMP: temp, TMP: temp, TMPDIR: temp });

function execute(command, args, stdio) {
  const result = spawnSync(command, args, { stdio, windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
  return result.stdout;
}

function run(command, ...args) {
  execute(command, args, "inherit");
}

if (testing) {
  process.env.RUST_TEST_THREADS ??= "4";
  run("cargo", "test", "--locked", "--all-features");
}
if (testing || generatingViews) {
  const { viewTypes } = await import("./view-types.mjs");
  const flags = testing ? ["--all-features"] : ["--features", "view-types"];
  const raw = execute("cargo", ["run", "--locked", ...flags, "--bin", "boards-view-types"], ["ignore", "pipe", "inherit"]);
  const views = viewTypes(raw.toString("utf8"));
  const path = outputPath("src/core/views.generated.ts");
  if (generatingViews) writeFileSync(path, views);
  else if (!existsSync(path) || readFileSync(path, "utf8").replaceAll("\r\n", "\n") !== views) {
    throw new Error("The checked-in view types are out of date. Run npm run generate:views.");
  }
  process.exit(0);
}
const library = windows ? "boards.dll" : process.platform === "darwin" ? "libboards.dylib" : "libboards.so";
run("cargo", "build", "--locked", "--release");
const engine = outputPath("dist/engine");
mkdirSync(engine, { recursive: true });
const source = `${dir}/release/${library}`;
const addon = outputPath(join(engine, "boards.node"));
// Windows locks the loaded DLL while a development server is running.
if (!existsSync(addon) || !readFileSync(source).equals(readFileSync(addon))) copyFileSync(source, addon);
run("cargo", "build", "--locked", "--release", "--target", target);
run("wasm-bindgen", `${dir}/${target}/release/boards.wasm`, "--target", "web", "--out-dir", engine);
