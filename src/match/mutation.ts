import { isId64 } from "../core/id.js";
import type { Selection } from "../core/move.js";
import { asBoolean, asObject, type Fields, InvalidInput, nonnegativeInteger, requiredString } from "./input.js";
import type { Decision } from "./session.js";

function selection(value: unknown): value is Selection {
  const field = asObject(value);
  switch (field.kind) {
    case "vertex": return isId64(field.id);
    case "vertices": return Array.isArray(field.ids) && field.ids.every(isId64);
    case "option": return typeof field.id === "string";
    default: return false;
  }
}

/** Check the wire shape only. The game owns the fields and legal actions. */
function decision(value: unknown): Decision {
  if (Array.isArray(value)) {
    if (value.every(isId64)) return value;
  } else {
    const fields = asObject(asObject(value).fields);
    if (Object.values(fields).every(selection)) return { fields: fields as Record<string, Selection> };
  }
  throw new InvalidInput("Invalid move or action sequence.");
}

function mutation(value: unknown) {
  const { kind, ...action } = asObject(value);
  switch (kind) {
    case "play": return { kind, decision: decision(action.decision) } as const;
    case "resign": return { kind, seat: nonnegativeInteger(action.seat, "seat") } as const;
    case "variation": return {
      kind, parent: nonnegativeInteger(action.parent, "parent node"), decision: decision(action.decision),
    } as const;
    case "rewind": return action.target === undefined ? { kind } as const
      : { kind, target: nonnegativeInteger(action.target, "rewind position") } as const;
    case "vote":
    case "answer-draw": return {
      kind, proposal: nonnegativeInteger(action.proposal, "proposal"), accept: asBoolean(action.accept, "answer"),
    } as const;
    case "offer-draw": return { kind } as const;
    case "cancel-draw": return { kind, proposal: nonnegativeInteger(action.proposal, "draw proposal") } as const;
    default: throw new InvalidInput("Unknown match action.");
  }
}

export function readMutation(body: Fields) {
  return {
    requestId: requiredString(body.requestId, 72, "request ID"),
    revision: nonnegativeInteger(body.revision, "revision"),
    action: mutation(body.action),
  } as const;
}

export type MutationRequest = ReturnType<typeof readMutation>;
export type MatchMutation = MutationRequest["action"];
