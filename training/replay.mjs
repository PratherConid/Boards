/** Verify a dataset or extract one game. Replay uses the app's rules
 * adapter, including the recorded outcomes of chance events. */
import { createReadStream } from "node:fs";
import { writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { isDeepStrictEqual } from "node:util";
import { writeMatchFile } from "../dist/src/match/files.js";
import { MatchSession } from "../dist/src/match/session.js";

function replay(row) {
  const match = new MatchSession(row.config, `AI game ${row.index}`);
  const nodes = row.events.map((event, parent) => ({ parent, event }));
  if (!match.synchronizeAfter({ ...match.header(), head: nodes.length }, 0, nodes)) {
    throw new Error("The recorded line is inconsistent with the initial position.");
  }
  const view = match.game.view(match.head);
  if (!view.result || view.ply !== row.plies || !isDeepStrictEqual(view.result, row.result)) {
    throw new Error("The replayed result differs from the recorded result.");
  }
  const { winners } = view.result;
  const values = match.game.info.seats.map((_, seat) => {
    if (!winners.length) return 0;
    if (!winners.includes(seat)) return -1;
    return winners.length === 1 ? 1 : 0;
  });
  if (!isDeepStrictEqual(row.values, values)) throw new Error("Seat values disagree with the result.");
  return match;
}

function checkExample(game, values, { node, actor, ply, value, draft, selected, policy }) {
  if (game.actor(node) !== actor || game.view(node).ply !== ply || values[actor] !== value) {
    throw new Error(`Incorrect training position or value at node ${node}.`);
  }
  const actions = game.actions(node, draft);
  const legal = new Set([...actions.vertices, ...actions.options.map(o => o.action)]);
  if (actions.canFinish) legal.add(actions.finish);
  let chosen = false;
  let total = 0;
  for (const [id, visits, target] of policy) {
    if (!legal.delete(id) || !Number.isSafeInteger(visits) || !Number.isSafeInteger(target)
      || target < 0 || target > visits) {
      throw new Error(`Invalid action or visit count at node ${node}.`);
    }
    if (id === selected && visits > 0) chosen = true;
    total += target;
  }
  if (legal.size || !chosen || !total) throw new Error(`Incomplete policy at node ${node}.`);
}

async function run(path, index, output) {
  const input = createReadStream(path, "utf8");
  const seen = new Set();
  let examples = 0;
  try {
    for await (const line of createInterface({ input, crlfDelay: Infinity })) {
      const row = JSON.parse(line);
      if (output && row.index !== index) continue;
      if (!Number.isSafeInteger(row.index) || row.index < 0 || seen.has(row.index)) {
        throw new Error(`Invalid or duplicate game index ${row.index}.`);
      }
      seen.add(row.index);
      try {
        const match = replay(row);
        if (output) {
          await writeFile(output, writeMatchFile(output, match), { flag: "wx" });
          return;
        }
        for (const example of row.examples) checkExample(match.game, row.values, example);
        examples += row.examples.length;
      } catch (error) {
        throw new Error(`Game ${row.index}: ${error.message}`, { cause: error });
      }
    }
    if (output) throw new Error(`No game with index ${index}.`);
    if (!seen.size) throw new Error("The dataset is empty.");
    console.log(`Verified games: ${seen.size}. Training examples: ${examples}.`);
  } finally {
    input.destroy();
  }
}

const args = process.argv.slice(2);
const [path, number, output] = args;
const index = Number(number);
const extract = args.length === 3 && Number.isSafeInteger(index) && index >= 0 && output.endsWith(".json");
if (!path || (args.length !== 1 && !extract)) {
  throw new Error("Usage: node training/replay.mjs records.jsonl [index game.json]");
}
await run(path, index, output);
