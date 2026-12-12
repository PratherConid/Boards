/** Object order has no meaning in records. Array order, including vertex and turn order, does. */
export function recordKey(value: unknown): string {
  return JSON.stringify(value, (_, item: unknown) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    const entries = Object.entries(item);
    entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    return Object.fromEntries(entries);
  });
}
