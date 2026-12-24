import type { Context } from '@quirky/plugin-sdk'
import type { WorkstreamsDb } from '../store/workstreams-db'
import { LIAISON_ROUTING_POLICY } from './workstream-decisions'

/**
 * Puts every question still waiting on the owner back in front of them after the host forgot it,
 * as on a restart. The host drops a repeat of a question it still holds, so a question shows once,
 * and an answered one is never asked again.
 */
export async function resubmitOpenQuestions(
  db: WorkstreamsDb,
  ownerApprovals: Pick<Context['ownerApprovals'], 'submit'> | undefined,
  projectKey: string
): Promise<void> {
  if (!ownerApprovals) {
    return
  }
  for (const ws of db.listWorkstreams(projectKey, { includeRestricted: true })) {
    for (const decision of ws.decisions) {
      if (decision.state !== 'waiting-on-you' || !decision.approvalId) {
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
