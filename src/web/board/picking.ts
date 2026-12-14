import { id64, indexOfId, type Id64 } from "../../core/id.js";

// WebGL 2 supports 32-bit unsigned attributes. A separate hit flag keeps both
// zero and 2^64 - 1 usable as vertex IDs. Avoid BigInt on the dense array path.
export function writePick(words: Uint32Array, offset: number, id?: Id64): void {
  if (typeof id === "string") {
    const value = BigInt(id);
    if (id64(value) !== id) throw new RangeError("Invalid pick ID.");
    words[offset] = Number(value & 0xffff_ffffn);
    words[offset + 1] = Number(value >> 32n);
  } else {
    const value = id === undefined ? 0 : indexOfId(id);
    words[offset] = value;
    words[offset + 1] = Math.floor(value / 2 ** 32);
  }
  words[offset + 2] = Number(id !== undefined);
}

export function readPick([low, high, hit]: Uint32Array): Id64 | undefined {
  if (!hit) return undefined;
  return high === 0 ? low : id64((BigInt(high) << 32n) | BigInt(low));
}
