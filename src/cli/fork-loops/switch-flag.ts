import { RuntimeClientError } from '../runtime/types'

/** Undefined when the flag wasn't passed, so `--flag=false` can turn a setting off. */
export function getBooleanFlag(
  flags: Map<string, string | boolean>,
  name: string
): boolean | undefined {
  const value = flags.get(name)
  if (value === undefined || typeof value === 'boolean') {
    return value
  }
  if (value === 'true' || value === 'false') {
    return value === 'true'
  }
  throw new RuntimeClientError(
    'invalid_argument',
    `--${name} is a switch; pass it bare or as --${name}=true|false (got "${value}")`
  )
}
