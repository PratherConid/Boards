import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { delimiter, resolve } from "node:path";

const windows = process.platform === "win32";
if (existsSync(".rust/cargo/bin")) {
  process.env.CARGO_HOME = resolve(".rust/cargo");
  process.env.RUSTUP_HOME = resolve(".rust/rustup");
  process.env.PATH = resolve(".rust/cargo/bin") + delimiter + process.env.PATH;
}

function run(command, ...args) {
  const result = spawnSync(command, args, { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

if (process.argv.includes("--test")) {
  process.env.RUST_TEST_THREADS ??= "4";
  run("cargo", "test", "--locked", "--all-features");
  process.exit(0);
}
const target = "wasm32-unknown-unknown";
const dir = process.env.CARGO_TARGET_DIR ?? "target";
const library = windows ? "boards.dll" : process.platform === "darwin" ? "libboards.dylib" : "libboards.so";
run("cargo", "build", "--locked", "--release");
mkdirSync("dist/engine", { recursive: true });
const source = `${dir}/release/${library}`;
const addon = "dist/engine/boards.node";
// Windows locks the loaded DLL while a development server is running.
if (!existsSync(addon) || !readFileSync(source).equals(readFileSync(addon))) copyFileSync(source, addon);
run("cargo", "build", "--locked", "--release", "--target", target);
run("wasm-bindgen", `${dir}/${target}/release/boards.wasm`, "--target", "web", "--out-dir", "dist/engine");
