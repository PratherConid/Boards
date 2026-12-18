/** Shared shape checks for external engine manifests. Each protocol owns
 * its vocabulary and the meaning of the declared features. */
export function manifestFields(value: unknown, keys: readonly string[], name: string) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(k => !keys.includes(k))) {
    throw new Error(`Invalid ${name}.`);
  }
  return value as Record<string, unknown>;
}

export function evaluationFields<Field extends string>(protocol: string, fields: readonly Field[], value: unknown = []) {
  if (!Array.isArray(value) || value.some(key => !fields.includes(key))) {
    throw new Error(`Unknown ${protocol} evaluation field.`);
  }
  return fields.filter(key => value.includes(key));
}
