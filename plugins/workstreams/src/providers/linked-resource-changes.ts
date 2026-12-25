import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { WorkstreamsDb } from '../store/workstreams-db'
import { findShownWorkstream } from './workstream-directory'

const PROVIDER = 'quirky.project-resources'

const id = z.string().min(1).max(256)
const revision = z.string().min(1).max(256).nullable()
const changedInput = z.object({
  /** The same change keeps its ID, however often it is sent. */
  noticeId: z.string().min(1).max(600),
  workstreamIds: z.array(id).min(1).max(100),
  resource: z.object({ id, name: z.string().min(1).max(1024) }),
  change: z.enum(['changed', 'missing', 'inaccessible', 'superseded', 'relinked']),
  reason: z.string().max(40).nullable(),
  bindingRevision: z.int().positive(),
  sourceRevision: revision,
  observedRevision: revision
})

const SUMMARIES: Record<z.infer<typeof changedInput>['change'], string> = {
  changed: 'A linked resource changed',
  missing: 'A linked resource is missing',
  inaccessible: "A linked resource can't be reached",
  superseded: 'A linked resource was superseded',
  relinked: 'A linked resource points to another source'
}

/**
 * Notes what happened to a linked resource in the activity of each open Workstream. It runs nothing
 * and decides nothing: whether work has to be checked again is up to whoever reads it.
 */
export function recordResourceChange(
  db: WorkstreamsDb,
  projectKey: string,
  raw: unknown,
  now = Date.now()
): { recorded: number } {
  const { noticeId, workstreamIds, ...change } = changedInput.parse(raw)
  const digest = createHash('sha256').update(JSON.stringify([change.resource.id, noticeId]))
  const activityId = `act_res_${digest.digest('hex').slice(0, 24)}`
  return db.transaction(() => {
    let recorded = 0
    for (const workstreamId of new Set(workstreamIds)) {
      const ws = findShownWorkstream(db, projectKey, workstreamId)
      if (!ws || ws.status === 'archived' || ws.activity.some((item) => item.id === activityId)) {
        continue
      }
      ws.activity.push({
        id: activityId,
        kind: 'log',
        actor: PROVIDER,
        summary: `${SUMMARIES[change.change]}: ${change.resource.name}`,
        payload: { resourceChange: change },
        createdAt: now
      })
      // The revision stays, because this changes nothing that someone could be editing. A resource
      // that is the Workstream itself would otherwise change again with every notice about it.
      if (db.updateWorkstreamCas(ws, ws.revision)) {
        recorded += 1
      }
    }
    return { recorded }
  })
}
