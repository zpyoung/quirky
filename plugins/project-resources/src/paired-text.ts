import type { Invocation } from '@quirky/plugin-sdk'
import { holdsCredential } from './address-credentials'

/** Quoted paths can hold spaces. Any other path ends at whitespace, so the text around it stays. */
const HOST_PATHS = [
  /(["'`])(?:file:\/\/|~)?\/[\w.-]+\/(?:(?!\1)[^\r\n]){0,1024}\1/g,
  /(?:\bfile:\/\/|(?<![\p{L}\p{N}_./%-])~?)\/[\w.-]+\/(?:\\ |[^\s"'`<>)\]])*/gu
]
/** A saved web address was checked for credentials, and it only opens when it is unchanged. */
const EXACT_FIELDS = new Set(['url', 'projectKey'])

/** Mirrors `redactPathsAndSecrets` of the host, which a packed plugin can't import. */
function withoutHostPaths(text: string): string {
  return holdsCredential(text)
    ? '[redacted-secret]'
    : HOST_PATHS.reduce((shown, path) => shown.replace(path, '[redacted-path]'), text)
}

/** For text that is about to be cut, because the rest of a cut path would no longer look like one. */
export const readableBy = ({ kind }: Pick<Invocation, 'kind'>, text: string): string =>
  kind === 'paired-device' ? withoutHostPaths(text) : text

/** Everything a paired device reads, because a person can write a path into any text. */
export function forPairedReader(value: unknown): unknown {
  if (typeof value === 'string') {
    return withoutHostPaths(value)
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
