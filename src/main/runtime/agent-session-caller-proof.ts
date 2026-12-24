import { createHmac, timingSafeEqual } from 'node:crypto'
import type { AgentSessionLease } from '../../shared/agent-session-record'

/** The proof a session's child is given; keyed by its spawn token, which never leaves the child. */
export function agentSessionCallerProof(spawnToken: string, sessionId: string): string {
  return createHmac('sha256', spawnToken).update(sessionId).digest('hex')
}

/** True when `proof` was given to a process this lease's owner, or its pending spawn, started. */
export function leaseAdmitsCallerProof(
  lease: Pick<AgentSessionLease, 'sessionId' | 'ownerProcess' | 'reservedSpawnToken'>,
  proof: unknown
): boolean {
  if (typeof proof !== 'string' || proof.length === 0) {
    return false
  }
  const presented = Buffer.from(proof)
  return [lease.ownerProcess?.spawnToken, lease.reservedSpawnToken].some((token) => {
    if (!token) {
      return false
    }
    const expected = Buffer.from(agentSessionCallerProof(token, lease.sessionId))
    return expected.length === presented.length && timingSafeEqual(expected, presented)
  })
}
