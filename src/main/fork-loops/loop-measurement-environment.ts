import { createHash } from 'node:crypto'
import { arch, cpus, release } from 'node:os'
import type { LoopTargets } from './loop-driver-types'

/** Names the machine a reading was taken on, hashed so nothing about it leaves the host. */
export function measurementEnvironment(target: LoopTargets['check']): string | null {
  if (target.type !== 'local') {
    return null
  }
  return createHash('sha256')
    .update(JSON.stringify([arch(), release(), cpus()[0]?.model ?? null]))
    .digest('hex')
}
