import type { Context } from '@quirky/plugin-sdk'
import type { WorkstreamsDb } from '../store/workstreams-db'
import { withinSyncDeadline } from './workstream-sync-deadline'

const SUMMARY_MAX_AGE_MS = 24 * 60 * 60 * 1000

/** Delivers recent reported summaries once to Needs you, replacing older updates and retrying failures. */
export async function publishWorkstreamUpdates(
  context: Pick<Context, 'contracts' | 'ownerApprovals'>,
  db: WorkstreamsDb,
  projectKey: string,
  deadline?: number
): Promise<void> {
  if (context.contracts?.['ownerApprovals.updates'] !== 1) {
    return
  }
  const workstreams = db.listWorkstreams(projectKey, { includeArchived: true })
  let attempted = 0
  for (const ws of workstreams) {
    if (attempted === 20 || (deadline !== undefined && Date.now() >= deadline)) {
      break
    }
    try {
      const summary = ws.summary
      const now = Date.now()
      if (
        !summary ||
        !Number.isFinite(summary.updatedAt) ||
        summary.updatedAt < now - SUMMARY_MAX_AGE_MS ||
        summary.updatedAt > now
      ) {
        continue
      }
      const operationId = `summary:${ws.id}:${summary.version}`
      if (db.getReceipt(projectKey, operationId)) {
        continue
      }
      attempted += 1
      const question = [
        ws.name.slice(0, 120),
        `Reported: ${summary.stand.slice(0, 600)}`,
        `Next: ${summary.next.slice(0, 600)}`,
        ...(summary.risks ? [`Risks: ${summary.risks.slice(0, 500)}`] : [])
      ].join('\n\n')
      for (let version = summary.version - 1; version > 0; version -= 1) {
        const correlationId = `summary:${ws.id}:${version}`
        if (db.getReceipt(projectKey, correlationId)) {
          await withinSyncDeadline(deadline, () =>
            context.ownerApprovals.withdraw({ projectKey, correlationId })
          )
          break
        }
      }
      const result = await withinSyncDeadline(deadline, () =>
        context.ownerApprovals.submit({
          operationId,
          projectKey,
          correlationId: operationId,
          question,
          informational: true,
          ...(context.contracts?.['ownerApprovals.occurredAt'] === 1
            ? { occurredAt: Math.floor(summary.updatedAt) }
            : {})
        })
      )
      db.saveReceipt(projectKey, operationId, 'summary.update', result, Date.now())
    } catch (error) {
      console.error('Could not deliver Workstream update', projectKey, ws.id, error)
    }
  }
}
