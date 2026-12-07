import { randomUUID } from 'node:crypto'
import type { DecisionAskDeps } from './workstream-decision-asks'
import type { DecisionBatches } from './workstream-decision-batches'

/**
 * Sends one waiting decision to the user at once, with `note` added to its notice. A batch already
 * open for the workstream is sent first, without the note; then the decision gets a fresh batch
 * id, persisted before it is opened by id and sent.
 * Does nothing once the decision is sent or no longer waits on the user. Only the present-avatar
 * path calls this; the liaison's own batching never does.
 */
export async function sendDecisionNow(
  workstreams: DecisionAskDeps['workstreams'],
  batches: DecisionBatches,
  workstreamId: string,
  decisionId: string,
  note: string | null = null
): Promise<void> {
  const sendOpen = async (): Promise<void> => {
    const open = batches.openBatchId(workstreamId)
    if (open !== null) {
      await batches.send(workstreamId, open)
    }
  }
  await sendOpen()
  const batchId = `batch_${randomUUID()}`
  let pending = false
  await workstreams.mutate(workstreamId, (draft) => {
    const decision = (draft.decisions ?? []).find((candidate) => candidate.id === decisionId)
    if (decision?.state === 'waiting-on-you' && decision.sentAt === null) {
      decision.batchId = batchId
      pending = true
    }
  })
  if (!pending) {
    return
  }
  if (!batches.openById(workstreamId, batchId)) {
    // a liaison batch opened while the decision was written; it goes out first, as above
    await sendOpen()
    batches.openById(workstreamId, batchId)
  }
  await batches.send(workstreamId, batchId, note)
}
