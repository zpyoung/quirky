import { createHash } from 'node:crypto'

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue }

/** Key order never matters. Throws on anything JSON would drop or change, so a digest can't hide it. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value)
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${Array.from(value, canonicalJson).join(',')}]`
  }
  if (typeof value === 'object') {
    const prototype: unknown = Object.getPrototypeOf(value)
    if (prototype === Object.prototype || prototype === null) {
      const entries = Object.entries(value).sort(([left], [right]) => (left < right ? -1 : 1))
      return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(',')}}`
    }
  }
  throw new TypeError('canonical_json_unsupported_value')
}

/** `kind` keeps two record types with equal fields from sharing a digest. */
export function canonicalDigest(kind: string, value: unknown): string {
  return createHash('sha256')
    .update(canonicalJson([kind, value]))
    .digest('hex')
}
