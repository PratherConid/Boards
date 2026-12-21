import { withBrowser } from "./browser/driver.mjs";
import { registryAt } from "../dist/test/gtp-fixture.js";
import { uciRegistry } from "../dist/test/uci-fixture.js";
import { runScenario } from "./browser/page.mjs";
import { desktop, mobile } from "./browser/chess.mjs";
import { touch, localHistory, projection, cleg } from "./browser/go.mjs";
import { dots, variants, webgl } from "./browser/variants.mjs";
import { records } from "./browser/records.mjs";
import { ai } from "./browser/ai.mjs";
import { uci } from "./browser/uci.mjs";
import { selfPlay } from "./browser/self-play.mjs";
import { online, rooms } from "./browser/online.mjs";
import { workspace } from "./browser/workspace.mjs";
import { setup } from "./browser/setup.mjs";

const chrome = process.argv[2] ?? process.env.BOARDS_CHROMIUM;
if (!chrome) throw new Error("Pass the path to Chromium or set BOARDS_CHROMIUM.");
const scenarios = new Map([
  desktop, mobile, workspace, touch, localHistory, projection, cleg, setup, dots, variants, webgl, online, rooms, records, selfPlay, ai, uci,
].map(run => [run.name, run]));
const registries = new Map([[ai, registryAt], [uci, uciRegistry]]);
const requested = process.argv.slice(3);
for (const name of requested.length ? requested : scenarios.keys()) {
  const scenario = scenarios.get(name);
  if (!scenario) throw new Error("Unknown browser scenario " + name + ". Choose from " + [...scenarios.keys()].join(", "));
  console.log("Running browser scenario " + name);
  await withBrowser(chrome, browser => runScenario(browser, scenario), registries.get(scenario));
}
console.log("Browser smoke passed.");
