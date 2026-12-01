import type { WorkstreamRollup } from './workstream-types'

export type RollupSessionPhase = 'needs-you' | 'working' | 'done' | 'idle'

/**
 * Counts member sessions per bucket. A session with an open escalation counts once, as needsYou,
 * whatever its phase; idle sessions count nowhere.
 */
export function rollupWorkstream(input: {
  memberSessions: readonly { sessionId: string; phase: RollupSessionPhase }[]
  openEscalationSessionIds: ReadonlySet<string>
}): WorkstreamRollup {
  const rollup: WorkstreamRollup = { needsYou: 0, working: 0, done: 0 }
  for (const session of input.memberSessions) {
    if (input.openEscalationSessionIds.has(session.sessionId) || session.phase === 'needs-you') {
      rollup.needsYou += 1
    } else if (session.phase === 'working') {
      rollup.working += 1
    } else if (session.phase === 'done') {
      rollup.done += 1
    }
  }
  return rollup
}
