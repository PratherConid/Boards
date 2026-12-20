import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { outputPath } from "../../../project-paths.ts";
import { Resvg } from "@resvg/resvg-js";
import { contours } from "d3-contour";

const size = 96;
const chess = code => side => `Chess_${code}${side}t45.svg`;
const xiangqi = code => side => `Xiangqi_${code}${side}1.svg`;
const kinds = {
  king: chess("k"), queen: chess("q"), rook: chess("r"),
  bishop: chess("b"), knight: chess("n"), pawn: chess("p"),
  cannon: xiangqi("c"), elephant: xiangqi("e"), horse: xiangqi("h"),
  general: xiangqi("g"), advisor: xiangqi("a"), chariot: xiangqi("r"), soldier: xiangqi("s"),
};
const trace = contours().size([size, size]).thresholds([128]);

function simplify(ring) {
  const points = ring.slice(0, -1);
  for (let i = points.length - 1; i >= 0 && points.length > 3; i--) {
    const [x, y] = points[i];
    const [ax, ay] = points.at(i - 1);
    const [bx, by] = points[(i + 1) % points.length];
    const dx = bx - ax, dy = by - ay;
    const deviation = Math.abs((x - ax) * dy - (y - ay) * dx);
    if (deviation <= .15 * Math.hypot(dx, dy)) points.splice(i, 1);
  }
  return points;
}

function outline(ring) {
  const round = value => Math.round(value * 10000) / 10000;
  const points = simplify(ring).map(([x, y]) => [round(2 * x / size - 1), round(1 - 2 * y / size)]);
  const area = points.reduce((sum, [x, y], i) => {
    const [nx, ny] = points[(i + 1) % points.length];
    return sum + x * ny - y * nx;
  }, 0);
  return area < 0 ? points.reverse() : points;
}

// Resvg returns premultiplied pixels. Store unpremultiplied RGBA runs for ImageData.
function encodePixels(pixels) {
  const runs = [];
  for (let i = 0; i < pixels.length; i += 4) {
    const alpha = pixels[i + 3];
    const channel = value => alpha ? Math.round(255 * value / alpha) : 0;
    const [red, green, blue] = pixels.subarray(i, i + 3).map(channel);
    const last = runs.length - 5;
    if (last >= 0 && runs[last] < 255 && runs[last + 1] === red && runs[last + 2] === green
        && runs[last + 3] === blue && runs[last + 4] === alpha) {
      runs[last]++;
    } else runs.push(1, red, green, blue, alpha);
  }
  return Buffer.from(runs).toString("base64");
}

function rasterize(filename) {
  const file = new URL(`./artwork/${filename}`, import.meta.url);
  const svg = readFileSync(file);
  // Xiangqi disks reach the source edges. Match the margins of the Western pieces.
  const inset = filename.startsWith("Xiangqi_") ? 8 : 0;
  const side = size - 2 * inset;
  const image = new Resvg(svg, { fitTo: { mode: "width", value: side } }).render();
  if (image.width !== side || image.height !== side) throw new Error(`Expected square artwork in ${file.pathname}`);
  const source = image.pixels;
  const pixels = Buffer.alloc(4 * size * size);
  for (let y = 0; y < side; y++) {
    pixels.set(source.subarray(4 * y * side, 4 * (y + 1) * side), 4 * ((y + inset) * size + inset));
  }
  const alpha = pixels.filter((_, i) => i % 4 === 3);
  const [mask] = trace(alpha);
  if (!mask.coordinates.length) throw new Error(`Empty Chess artwork in ${file.pathname}`);
  return { outlines: mask.coordinates.map(([ring]) => outline(ring)), runs: encodePixels(pixels) };
}

const lines = [
  "// Generated from artwork/*.svg by generate-piece-artwork.mjs.",
  "// Artwork attribution and license are in artwork/LICENSE.md.",
  'import type { Point } from "../../../web/board/geometry.js";',
  'import type { pieceNames } from "../pieces.js";',
  "",
  `export const chessArtworkSize = ${size};`,
  "export const chessArtwork = {",
];
for (const [kind, filename] of Object.entries(kinds)) {
  lines.push(`  ${kind}: [`);
  for (const side of ["l", "d"]) {
    const { outlines, runs } = rasterize(filename(side));
    lines.push("    { outlines: [");
    for (const points of outlines) {
      lines.push("      [");
      for (let i = 0; i < points.length; i += 6) {
        lines.push("        " + points.slice(i, i + 6).map(point => JSON.stringify(point)).join(", ") + ",");
      }
      lines.push("      ],");
    }
    lines.push("    ], runs:");
    const chunks = runs.match(/.{1,96}/g);
    chunks.forEach((chunk, i) => lines.push(`      "${chunk}"${i === chunks.length - 1 ? "," : " +"}`));
    lines.push("    },");
  }
  lines.push("  ],");
}
lines.push('} satisfies Record<typeof pieceNames[number], readonly [',
  "{ outlines: readonly (readonly Point[])[]; runs: string }, { outlines: readonly (readonly Point[])[]; runs: string },",
  "]>;", "");
writeFileSync(outputPath(join(import.meta.dirname, "piece-artwork.generated.ts")), lines.join("\n"));
