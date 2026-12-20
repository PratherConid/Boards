import type { RemoteSearch } from "../ai/remote.js";
import type { EngineSettings } from "../ai/types.js";
import type { GameRequest } from "../games/catalog.js";
import { asBoolean, asObject, asString, type Fields, InvalidInput, nonnegativeInteger, requiredString } from "./input.js";
import { maxMatchTitleLength, type OnlineSetup, type SeatPlan } from "./protocol.js";

// These discriminants select the next validator. Rust checks game-specific
// fields and the server checks settings against the available algorithms.
function gameRequest(value: unknown): GameRequest {
  const config = asObject(value);
  if (typeof config.game !== "string") throw new InvalidInput("Choose a game.");
  return config as GameRequest;
}

function engineRequest(value: unknown): EngineSettings {
  const engine = asObject(value);
  if (typeof engine.algorithm !== "string") throw new InvalidInput("Choose an AI algorithm.");
  return engine as EngineSettings;
}

function readSeat(value: unknown): SeatPlan {
  if (value === "open" || value === "host") return value;
  const seat = asObject(value);
  if (!("engine" in seat)) return { invite: asString(seat.invite, "invitee") };
  if ("invite" in seat) throw new InvalidInput("Choose either a player or an AI.");
  return { engine: engineRequest(seat.engine) };
}

export function readSetup(body: Fields): OnlineSetup {
  if (!Array.isArray(body.seats)) throw new InvalidInput("Choose an assignment for every seat.");
  const clock = body.clock === undefined ? undefined : asObject(body.clock);
  return {
    config: gameRequest(body.config),
    title: requiredString(body.title, maxMatchTitleLength, "game name").trim(),
    listed: asBoolean(body.listed, "listing setting"),
    randomizeSeats: body.randomizeSeats === undefined ? false : asBoolean(body.randomizeSeats, "seat assignment"),
    seats: body.seats.map(readSeat),
    clock: clock && {
      initialMs: nonnegativeInteger(clock.initialMs, "initial time"),
      incrementMs: nonnegativeInteger(clock.incrementMs, "clock increment"),
    },
  };
}

export function readSearch(body: Fields): RemoteSearch {
  const { line, prefix, operation = "review" } = body;
  if (!Array.isArray(line) || !Array.isArray(prefix) || prefix.some(i => !Number.isSafeInteger(i) || i < 0)
    || (operation !== "play" && operation !== "review" && operation !== "continuous") || "checkpoint" in body) {
    throw new InvalidInput("Invalid analysis request.");
  }
  return {
    config: gameRequest(body.config), settings: engineRequest(body.settings), line, prefix, operation,
    actor: nonnegativeInteger(body.actor, "acting seat"),
    timeMs: body.timeMs === undefined ? undefined : nonnegativeInteger(body.timeMs, "time allowance"),
  };
}
