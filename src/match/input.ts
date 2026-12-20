/** A malformed wire value. Hosts decide how to report it to the caller. */
export class InvalidInput extends Error {}

export type Fields = Record<string, unknown>;

export function asObject(value: unknown): Fields {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new InvalidInput("Expected a JSON object.");
  return value as Fields;
}

export function requiredString(value: unknown, max: number, label: string): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new InvalidInput(`Invalid ${label}.`);
  return value;
}

export function nonnegativeInteger(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new InvalidInput(`Invalid ${label}.`);
  return value;
}

export function asBoolean(value: unknown, label: string): boolean {
  if (typeof value !== "boolean") throw new InvalidInput(`Invalid ${label}.`);
  return value;
}

export function asString(value: unknown, label: string): string {
  if (typeof value !== "string") throw new InvalidInput(`Invalid ${label}.`);
  return value;
}
