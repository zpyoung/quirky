import { resolveQuirkydBindHost } from '../../shared/quirkyd-bind-address'
import { RuntimeClientError } from './types'

/** Convert a CLI bind value into the normalized literal address used by serve. */
export function resolveServeBindValue(raw: string): string {
  try {
    return resolveQuirkydBindHost(raw)
  } catch (error) {
    throw new RuntimeClientError(
      'invalid_argument',
      error instanceof Error ? error.message : `Invalid --bind value: ${raw}`
    )
  }
}

/** Return undefined only when the flag is absent; explicit empty values are invalid. */
export function getOptionalServeBind(flags: Map<string, string | boolean>): string | undefined {
  if (!flags.has('bind')) {
    return undefined
  }
  const raw = flags.get('bind')
  if (typeof raw !== 'string' || raw.length === 0) {
    throw new RuntimeClientError('invalid_argument', 'Missing value for --bind.')
  }
  return resolveServeBindValue(raw)
}
