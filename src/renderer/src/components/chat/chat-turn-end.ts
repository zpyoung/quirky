import type { AgentJournalTurnLifecycle } from '../../../../shared/agent-session-journal-types'
import { agentTurnVerdict } from '../../../../shared/agent-turn-outcome'
import type { ChatTurnEnd } from './chat-turn-types'

/** Project a settled turn's outcome and timing, omitting unconfirmed end times. */
export function chatTurnEnd(record: AgentJournalTurnLifecycle): ChatTurnEnd | null {
  if (record.state === 'running') {
    return null
  }
  const verdict = agentTurnVerdict({ state: record.state, outcome: record.outcome ?? null })
  const start = record.startedAt ?? record.requestedAt
  const durationMs =
    record.durationMs ??
    (record.completedAt !== undefined && start !== undefined
      ? Math.max(0, record.completedAt - start)
      : undefined)
  const state: ChatTurnEnd['state'] =
    verdict === 'interruption' || verdict === 'unconfirmed'
      ? 'interrupted'
      : verdict === 'failure'
        ? 'failed'
        : verdict === 'cancellation' || verdict === 'superseded'
          ? 'stopped'
          : 'done'
  const { completedAt } = record
  return {
    state,
    ...(durationMs === undefined ? {} : { durationMs }),
    ...(verdict === 'unconfirmed' || completedAt === undefined ? {} : { completedAt })
  }
}
