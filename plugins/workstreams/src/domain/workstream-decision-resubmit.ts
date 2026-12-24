import type { Context } from '@quirky/plugin-sdk'
import type { WorkstreamsDb } from '../store/workstreams-db'
import type { WorkstreamDecision, WorkstreamRecord } from './workstream-types'
import { LIAISON_ROUTING_POLICY } from './workstream-decisions'

function openOwnerQuestion(
  ws: WorkstreamRecord | null,
  decisionId: string
): WorkstreamDecision | null {
  if (!ws || ws.status === 'closing' || ws.status === 'archived') {
    return null
  }
  const decision = ws.decisions.find((entry) => entry.id === decisionId)
  if (
    !decision ||
    decision.state !== 'waiting-on-you' ||
    !decision.approvalId ||
    decision.withdrawnByCloseAt !== undefined
  ) {
    return null
  }
  return decision
}

/**
 * Puts every question still waiting on the owner back in front of them after the host forgot it,
 * as on a restart. The host drops a repeat of a question it still holds, so a question shows once.
 * A question settled or withdrawn by close is not asked again; an answer the host had not yet
 * handed to this plugin when it restarted is lost with it, so that question is asked once more.
 */
export async function resubmitOpenQuestions(
  db: WorkstreamsDb,
  ownerApprovals: Pick<Context['ownerApprovals'], 'submit'> | undefined,
  projectKey: string
): Promise<void> {
  if (!ownerApprovals) {
    return
  }
  for (const listed of db.listWorkstreams(projectKey, { includeRestricted: true })) {
    for (const { id } of listed.decisions) {
      // re-read right before submitting: an answer or close may have landed during an earlier await
      const decision = openOwnerQuestion(db.getWorkstream(projectKey, listed.id), id)
      if (!decision) {
        continue
      }
      try {
        await ownerApprovals.submit({
          operationId: `decision:${decision.id}:${decision.reopenCount}:ask`,
          projectKey,
          correlationId: decision.id,
          question: decision.question,
          options: decision.options,
          floor: decision.floor ?? undefined,
          batchWindowMs: decision.floor ? 0 : LIAISON_ROUTING_POLICY.batchWindowMs
        })
      } catch (error) {
        console.error('Could not ask the owner again', decision.id, error)
      }
    }
  }
}
