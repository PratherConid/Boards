/** Canonical JSON encoding for an unsigned 64-bit ID, shared with engine/id.rs.
 * Decimal strings preserve the high range when a JS number would lose bits. */
export type Id64 = number | `${bigint}`;

const maxId = (1n << 64n) - 1n;

export function id64(value: bigint): Id64 {
  if (value < 0n || value > maxId) throw new RangeError("Invalid unsigned 64-bit ID.");
  return value <= Number.MAX_SAFE_INTEGER ? Number(value) : `${value}`;
}

/** A dense JS array can only contain entries in the safe numeric range. */
export function indexOfId(id: Id64): number {
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 0) {
    throw new RangeError("ID is outside the local index range.");
  }
  return id;
}
