/** Positions and their events are shared by snapshots, views and branches.
 * Only freeze records we own, never the caller's request or import. */
export function freezeRecord<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freezeRecord(child);
  }
  return value;
}

/** Object order has no meaning in records. Array order, including vertex and turn order, does. */
export function recordKey(value: unknown): string {
  return JSON.stringify(value, (_, item: unknown) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    const entries = Object.entries(item);
    entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    return Object.fromEntries(entries);
  });
}
