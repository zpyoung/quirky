import { resolveQuirkydBindHost } from '../../shared/quirkyd-bind-address'
import { getPresentStringFlag } from '../flags'
import { RuntimeClientError } from './types'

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

export function getOptionalServeBind(flags: Map<string, string | boolean>): string | undefined {
  const raw = getPresentStringFlag(flags, 'bind')
  return raw === undefined ? undefined : resolveServeBindValue(raw)
}
