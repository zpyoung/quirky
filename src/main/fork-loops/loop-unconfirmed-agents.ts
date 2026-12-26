import type { LoopNestedWorkStore } from './loop-nested-work-store'

/** An agent the loop started that nothing shows to have ended. */
export type UnconfirmedAgent = {
  opId: string
  n: number | null
  attempt: number | null
  startedAt: number
  wasAskedToStop: boolean
}

/** Null when the records can't be read, so nobody takes that for none. */
export function unconfirmedAgentsIn(
  store: Pick<LoopNestedWorkStore, 'openSessions'>
): (loopId: string) => UnconfirmedAgent[] | null {
  return (loopId) => {
    try {
      return store
        .openSessions(loopId)
        .filter(
          ({ lastSeen, stop }) =>
            lastSeen === 'unknown' || (stop === 'unproven' && lastSeen !== 'exited')
        )
        .map(({ opId, n, attempt, createdAt, stop }) => ({
          opId,
          n,
          attempt,
          startedAt: createdAt,
          wasAskedToStop: stop === 'unproven'
        }))
    } catch (error) {
      console.warn(`[loops] could not read the agents of loop ${loopId}:`, error)
      return null
    }
  }
}
