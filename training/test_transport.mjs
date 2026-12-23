// Run the same TypeScript tensor adapter and WASM backend as a Boards client.
import { readFileSync } from "node:fs";
import { Network } from "../src/ai/onnx-runtime.ts";

const { inputs, positions } = JSON.parse(readFileSync(0, "utf8"));
const network = await Network.load({ bytes: readFileSync(process.argv[2]), inputs }, "wasm");
try {
  const results = [];
  for (const position of positions) results.push(await network.predict(position));
  process.stdout.write(JSON.stringify(results));
} finally {
  await network.release();
}
