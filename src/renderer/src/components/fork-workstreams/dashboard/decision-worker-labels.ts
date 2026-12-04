import type { WorkstreamMemberSession } from '@/fork-workstreams/workstream-selectors'
import type { Decision } from '../../../../../shared/fork-workstreams/workstream-decision-types'

/** The labels of the workers a decision refers to, or that raised it, for the decision cards and sheet. */
export function workerLabelsForDecision(
  sessions: readonly WorkstreamMemberSession[],
  decision: Decision | undefined
): string[] {
  const sessionIds = new Set([
    ...(decision?.refs.workerSessionIds ?? []),
    ...(decision?.source.workerSessionId ? [decision.source.workerSessionId] : [])
  ])
  return [...sessionIds].flatMap((sessionId) => {
    const label = sessions.find((session) => session.sessionId === sessionId)?.label
    return label ? [label] : []
  })
}
