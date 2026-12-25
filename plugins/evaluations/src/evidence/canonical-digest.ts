import { createHash } from 'node:crypto'
import { canonicalJson } from '@quirky/plugin-sdk/canonical-json'

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue }

/** `kind` keeps two record types with equal fields from sharing a digest. */
export function canonicalDigest(kind: string, value: unknown): string {
  return createHash('sha256')
    .update(canonicalJson([kind, value]))
    .digest('hex')
}
