import type { Invocation } from '@quirky/plugin-sdk'
import { withoutHostPaths } from '@quirky/plugin-sdk/paired-text'
import { holdsCredential } from './address-credentials'

/** A saved web address was checked for credentials, and it only opens when it is unchanged. */
const EXACT_FIELDS = new Set(['url', 'projectKey'])

const withoutPrivateText = (text: string): string =>
  holdsCredential(text) ? '[redacted-secret]' : withoutHostPaths(text)

/** For text that is about to be cut, because the rest of a cut path would no longer look like one. */
export const readableBy = ({ kind }: Pick<Invocation, 'kind'>, text: string): string =>
  kind === 'paired-device' ? withoutPrivateText(text) : text

/** Everything a paired device reads, because a person can write a path into any text. */
export function forPairedReader(value: unknown): unknown {
  if (typeof value === 'string') {
    return withoutPrivateText(value)
  }
  if (Array.isArray(value)) {
    return value.map(forPairedReader)
  }
  return typeof value === 'object' && value !== null
    ? Object.fromEntries(
        Object.entries(value).map(([name, child]) => [
          name,
          EXACT_FIELDS.has(name) ? child : forPairedReader(child)
        ])
      )
    : value
}
