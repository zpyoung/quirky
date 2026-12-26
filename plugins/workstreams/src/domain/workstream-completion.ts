import type { WorkstreamsDb } from '../store/workstreams-db'
import { hasPendingDecisionDelivery } from './workstream-decision-delivery'
import { readWorkstreamProgress } from './workstream-progress'
import type { WorkstreamRecord } from './workstream-types'

/** Recognizes tracked completion without deleting workspaces, stopping agents, or closing consumer scopes. */
export async function reconcileWorkstreamCompletion(
  context: Parameters<typeof readWorkstreamProgress>[0],
  db: WorkstreamsDb,
  ws: WorkstreamRecord,
  deadline?: number
) {
  const progress = await readWorkstreamProgress(context, ws, deadline)
  const completion = progress.completion
  if (!completion || (deadline !== undefined && Date.now() >= deadline)) {
    return { workstream: ws, progress }
  }
  const previous = ws.activity.findLast((activity) => activity.payload?.completion)
  if (previous?.payload?.completion === completion.fingerprint) {
    return { workstream: ws, progress }
  }
  const workstream = db.transaction(() => {
    const current = db.getWorkstream(ws.projectKey, ws.id)
    if (
      !current ||
      current.status !== 'active' ||
      current.revision !== ws.revision ||
      db.getActiveLeaseForScope(ws.id, Date.now()) ||
      hasPendingDecisionDelivery(db, current) ||
      // archiving first would skip the stops and deletions the owner approved
      current.decisions.some((decision) => decision.closeRequest?.run?.state === 'approved')
    ) {
      return current ?? ws
    }
    const revision = current.revision
    const stand =
      completion.basis === 'tasks-done'
        ? 'Completed: all tracked tasks are done.'
        : 'Completed: all member PRs / MRs are merged.'
    current.activity.push({
      id: `completion_${current.lifecycleEpoch}_${revision}`,
      kind: 'lifecycle',
      actor: 'workstreams',
      summary: stand,
      payload: {
        completion: completion.fingerprint,
        basis: completion.basis,
        checkedAt: progress.checkedAt,
        previousSummary: current.summary
      },
      createdAt: progress.checkedAt
    })
    const lastTaskUpdate = Math.max(0, ...current.todos.map((todo) => todo.updatedAt))
    // review inspection has no merge timestamp, so it cannot date a report as stale.
    if (!current.summary || current.summary.updatedAt < lastTaskUpdate) {
      current.summary = {
        version: (current.summary?.version ?? 0) + 1,
        stand,
        next: 'No remaining tracked work.',
        risks: null,
        reason: 'automatic_completion',
        updatedBy: 'workstreams',
        updatedAt: progress.checkedAt,
        seenVersion: current.summary?.seenVersion ?? 0
      }
    }
    current.status = 'archived'
    current.archivedAt = progress.checkedAt
    current.updatedAt = progress.checkedAt
    current.revision += 1
    if (!db.updateWorkstreamCas(current, revision)) {
      throw new Error('Workstream changed while recognizing completion.')
    }
    return current
  })
  return { workstream, progress }
}
