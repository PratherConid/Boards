import { engineRules } from "../../engine/adapter.js";
import type { DotsConfig } from "./board.js";

export const dotsRules = (config: DotsConfig) => engineRules({ ...config, game: "dots" });
