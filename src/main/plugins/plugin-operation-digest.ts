import { createHash } from 'node:crypto'

export function operationDigest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}
