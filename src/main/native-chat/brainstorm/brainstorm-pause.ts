import type { AgentJournalItemBody } from '../../../shared/agent-session-journal-types'
import type { AgentJournalBrainstormStateItem } from '../../../shared/agent-session-brainstorm/brainstorm-journal-items'

export type BrainstormPause = NonNullable<AgentJournalBrainstormStateItem['paused']>

/** Why the agent stopped, when this row reports one of the failures a brainstorm pauses on. */
export function brainstormPauseFromRow(body: AgentJournalItemBody): BrainstormPause | null {
  if (body.kind !== 'status' || !body.failure) {
    return null
  }
  const { kind, usageLimit } = body.failure
  if (kind === 'usageLimitReached') {
    const resetsAt = usageLimit?.resetsAt
    return {
      reason: 'usage-limit',
      ...(resetsAt === undefined ? {} : { resetsAt: new Date(resetsAt).toISOString() })
    }
  }
  if (kind === 'providerExited') {
    return { reason: 'exited' }
  }
  return kind === 'providerStartFailed' ? { reason: 'start-failed' } : null
}
