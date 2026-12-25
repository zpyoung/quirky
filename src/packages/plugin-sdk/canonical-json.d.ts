/**
 * JSON with sorted keys, so equal values give the same text and the same digest. Throws on anything
 * JSON would drop or change, such as `undefined`, `NaN` or a `Date`.
 */
export function canonicalJson(value: unknown): string
