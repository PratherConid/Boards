import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import { boardPresetNames, boardPresetUrl } from "../assets/cleg-presets.js";
import { clegFontNames } from "../core/cleg/font-names.js";
import { programFile, programNames as chessProgramNames } from "../games/chess/program-names.js";
import { projectRoot } from "../project-paths.js";

const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".wasm": "application/wasm",
  ".map": "application/json; charset=utf-8",
  ".ttf": "font/ttf",
  ".cleg": "text/plain; charset=utf-8",
  ".dl": "text/plain; charset=utf-8",
};
const compress = promisify(gzip);
const inferenceAssets = [
  "ort.wasm.min.mjs", "ort.webgpu.min.mjs",
  "ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm",
  "ort-wasm-simd-threaded.asyncify.mjs", "ort-wasm-simd-threaded.asyncify.wasm",
];
const files = new Map([
  ...inferenceAssets.map(name => [`/build/${name}`, `node_modules/onnxruntime-web/dist/${name}`] as const),
  ["/", "public/index.html"],
  ["/styles.css", "dist/browser/styles.css"],
  ["/styles.css.map", "dist/browser/styles.css.map"],
  ["/build/boards_bg.wasm", "dist/engine/boards_bg.wasm"],
  ["/build/ai-worker.js", "dist/browser/ai-worker.js"],
  ["/build/ai-worker.js.map", "dist/browser/ai-worker.js.map"],
  ["/build/main.js", "dist/browser/main.js"],
  ["/build/main.js.map", "dist/browser/main.js.map"],
  ...clegFontNames.map(font => [`/fonts/cleg/${font}.ttf`, `public/fonts/cleg/${font}.ttf`] as const),
  ...boardPresetNames.map(name => [boardPresetUrl(name), `public/board_presets/${name}.cleg`] as const),
  ...chessProgramNames.map(name => [`/chess_moves/${name}.dl`, `public/chess_moves/${programFile(name)}`] as const),
]);

interface Asset {
  readonly modified: number;
  readonly bytes: Buffer;
  readonly tag: string;
  compressed?: Promise<Buffer>;
}

const assets = new Map<string, Asset>();

async function assetAt(file: string): Promise<Asset | undefined> {
  const metadata = await stat(file);
  if (!metadata.isFile()) return undefined;
  const known = assets.get(file);
  if (known?.modified === metadata.mtimeMs && known.bytes.length === metadata.size) return known;
  const bytes = await readFile(file);
  const tag = `W/"${createHash("sha256").update(bytes).digest("base64url")}"`;
  const asset = { modified: metadata.mtimeMs, bytes, tag };
  assets.set(file, asset);
  return asset;
}

function acceptsGzip(header: string = ""): boolean {
  let wildcard = false;
  for (const entry of header.toLowerCase().split(",")) {
    const [encoding, ...params] = entry.split(";").map(value => value.trim());
    const quality = params.find(value => /^q\s*=/.test(value));
    const accepted = quality === undefined || Number(quality.split("=")[1]) > 0;
    if (encoding === "gzip") return accepted;
    if (encoding === "*") wildcard = accepted;
  }
  return wildcard;
}

export async function serveStatic(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<boolean> {
  if (req.method !== "GET" && req.method !== "HEAD") return false;
  const target = files.get(pathname);
  if (!target) return false;
  const file = resolve(projectRoot, target);
  if (!file.startsWith(projectRoot + sep)) return false;
  try {
    const asset = await assetAt(file);
    if (!asset) return false;
    const headers = {
      "Content-Type": types[extname(file)],
      "Cache-Control": "no-cache",
      "ETag": asset.tag,
      "Vary": "Accept-Encoding",
    };
    const tags = req.headers["if-none-match"]?.split(",").map(tag => tag.trim().replace(/^W\//, ""));
    if (tags?.includes("*") || tags?.includes(asset.tag.slice(2))) {
      res.writeHead(304, headers).end();
      return true;
    }
    const useGzip = asset.bytes.length >= 512 && acceptsGzip(req.headers["accept-encoding"]);
    const bytes = useGzip ? await (asset.compressed ??= compress(asset.bytes)) : asset.bytes;
    res.writeHead(200, { ...headers, "Content-Length": bytes.length, ...(useGzip && { "Content-Encoding": "gzip" }) });
    res.end(req.method === "HEAD" ? undefined : bytes);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}
