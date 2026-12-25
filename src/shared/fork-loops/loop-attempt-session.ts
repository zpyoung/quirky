import type { LoopAgentSessionView } from './loop-agent-report'

/** Who made an attempt: the last session that had come up by the time it ended, or null. */
export function attemptSession(
  { time }: { time: { endedAt: number } },
  sessions: readonly LoopAgentSessionView[]
): LoopAgentSessionView | null {
  return (
    sessions.findLast(
      ({ state, startedAt }) =>
        state !== 'starting' && state !== 'failed' && startedAt <= time.endedAt
    ) ?? null
  )
}
