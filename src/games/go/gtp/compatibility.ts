import type { GameMetadata, StandardGo } from "../../../core/views.generated.js";
import type { GtpCapabilities } from "./capabilities.js";

export interface GtpPosition extends Pick<StandardGo, "ko" | "scoring" | "suicide" | "komi"> {
  readonly width: number;
  readonly height: number;
  readonly initial: readonly string[];
}

/** The native rules supply the same verified coordinates to both protocols. */
export function inspectGtpGame(metadata: GameMetadata) {
  if (!metadata || !("standard" in metadata)) throw new Error("GTP requires a Go game.");
  const { standard } = metadata;
  if ("Err" in standard) return { error: standard.Err } as const;
  const { grid, ko, komi, suicide, scoring } = standard.Ok;
  if ("Err" in grid) return { error: grid.Err } as const;
  const { width, height, initial } = grid.Ok;
  const position: GtpPosition = {
    width, height, ko, komi, suicide, scoring, initial: initial.map(pair => pair.join(" ")),
  };
  return { grid: grid.Ok, position };
}

/** Use the same check for the browser, saved seats and the normalized turn
 * received by the server. Never infer an engine's limits from its name. */
export function gtpPositionIssue(position: GtpPosition, capabilities: GtpCapabilities, gnuGoMonteCarlo = false): string | undefined {
  const { width, height, ko, scoring, suicide, komi, initial } = position;
  const { rules, boardSizes, komi: range } = capabilities;
  if (width !== height && !capabilities.rectangular) return "This engine needs a square board.";
  if (gnuGoMonteCarlo && (width !== height || width > 9)) {
    return "Monte Carlo needs a square board up to 9×9. Turn it off or choose a smaller square board.";
  }
  if (boardSizes) {
    if ("min" in boardSizes) {
      if (Math.min(width, height) < boardSizes.min || Math.max(width, height) > boardSizes.max) {
        return `This engine supports side lengths from ${boardSizes.min} to ${boardSizes.max}.`;
      }
    } else if (!boardSizes.includes(width) || !boardSizes.includes(height)) {
      return `This engine supports side lengths of ${boardSizes.join(", ")}.`;
    }
  }
  if (!rules.ko.includes(ko)) return `This engine supports these ko rules only — ${rules.ko.join(", ")}.`;
  if (scoring !== rules.scoring) return `This engine needs ${rules.scoring} scoring.`;
  if (suicide !== rules.suicide) return `This engine needs suicide ${rules.suicide ? "enabled" : "disabled"}.`;
  if (!Number.isFinite(komi)) return "GTP needs a finite komi difference.";
  if (range) {
    if (komi < range.min || komi > range.max) return `This engine needs komi between ${range.min} and ${range.max}.`;
    if (range.step) {
      const n = komi / range.step;
      if (Math.abs(n - Math.round(n)) > 1e-9) return `This engine needs komi in multiples of ${range.step}.`;
    }
  }
  if (initial.length && !capabilities.setup) return "This engine cannot load setup stones.";
}
