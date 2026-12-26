import type { Context } from '@quirky/plugin-sdk'
import type { WorkstreamsDb } from '../store/workstreams-db'
import { openChatProblem } from './open-checkout-chats'
import { removalReceiptId } from './workstream-checkout-removal'
import { ClosePaused, isCloseInFlight, type WorkstreamClose } from './workstream-close'
import { CLOSE_ANSWER_STANDS_MS } from './workstream-close-request'
import type {
  WorkstreamCloseRequest,
  WorkstreamDecision,
  WorkstreamRecord
} from './workstream-types'

const MAX_TRIES = 10
const RETRYABLE = new Set([
  'preview_stale',
  'preview_expired',
  'coordinator_starting',
  'close_in_progress'
])

type Run = NonNullable<WorkstreamCloseRequest['run']>
type RunTarget = { projectKey: string; workstreamId: string; decisionId: string }

/** Changes an approval that hasn't finished; false once it has. */
function editRun(db: WorkstreamsDb, target: RunTarget, change: Partial<Run>): boolean {
  return db.transaction(() => {
    const ws = db.getWorkstream(target.projectKey, target.workstreamId)
    const run = ws?.decisions.find((entry) => entry.id === target.decisionId)?.closeRequest?.run
    if (!ws || run?.state !== 'approved') {
      return false
    }
    Object.assign(run, change)
    const revision = ws.revision
    ws.revision += 1
    ws.updatedAt = Date.now()
    return db.updateWorkstreamCas(ws, revision)
  })
}

/** Why an approval that hasn't begun can no longer run, or null when it can. */
function lapsed(ws: WorkstreamRecord, decision: WorkstreamDecision, run: Run): string | null {
  if (ws.status === 'archived') {
    return 'The workstream was closed another way first.'
  }
  if (decision.lifecycleEpoch !== ws.lifecycleEpoch) {
    return 'The workstream was reopened after this was asked.'
  }
  return Date.now() - run.approvedAt >= CLOSE_ANSWER_STANDS_MS
    ? 'The approval is more than a day old. Ask again.'
    : null
}

async function runApprovedClose(
  context: Pick<Context, 'projects' | 'sessions'>,
  db: WorkstreamsDb,
  closer: WorkstreamClose,
  ws: WorkstreamRecord,
  decision: WorkstreamDecision,
  approved: { request: WorkstreamCloseRequest; run: Run },
  deadline: number
): Promise<void> {
  const { request, run } = approved
  const target = { projectKey: ws.projectKey, workstreamId: ws.id, decisionId: decision.id }
  const close = {
    projectKey: ws.projectKey,
    workstreamId: ws.id,
    operationId: `close_${decision.id}`,
    removeMemberKeys: request.checkouts.map((checkout) => checkout.memberKey),
    approved: { decisionId: decision.id, request },
    deadline
  }
  const begun = ws.status === 'closing' && ws.closingOperationId === close.operationId
  if (!begun) {
    const reason = lapsed(ws, decision, run)
    if (reason) {
      editRun(db, target, { state: 'not_closed', reason })
      return
    }
    if (ws.status === 'closing') {
      return
    }
  }
  if (run.tries >= MAX_TRIES) {
    const reason = `Quirky tried ${MAX_TRIES} times. ${run.reason ?? 'It could not finish.'}`
    if (begun) {
      closer.abandon(close, reason)
    } else {
      editRun(db, target, { state: 'not_closed', reason })
    }
    return
  }
  if (!editRun(db, target, { tries: run.tries + 1 })) {
    return
  }
  try {
    // a deleted checkout may no longer show which project it belonged to
    const remaining = request.checkouts.filter(
      ({ memberKey }) =>
        !db.getReceipt(ws.projectKey, removalReceiptId(close.operationId, memberKey))
    )
    const chat = await openChatProblem(context, ws, remaining)
    if (chat) {
      // a close that has begun waits for that agent to end
      editRun(db, target, { reason: chat, ...(begun ? {} : { state: 'not_closed' }) })
      return
    }
    if (begun) {
      await closer.resume(close)
      return
    }
    const read = await closer.preview(close)
    const result = read.ok
      ? await closer.commit({ ...close, previewId: read.preview.previewId })
      : { status: 'refused' as const, code: read.code, reason: read.reason }
    if (result.status === 'refused') {
      editRun(db, target, {
        reason: result.reason,
        ...(RETRYABLE.has(result.code) ? {} : { state: 'not_closed' })
      })
    }
  } catch (error) {
    if (error instanceof ClosePaused && error.progressed) {
      // running out of time is no failed try when the run got something done
      editRun(db, target, { tries: run.tries })
      return
    }
    console.error('Could not finish an approved close', ws.id, error)
    editRun(db, target, { reason: error instanceof Error ? error.message : String(error) })
  }
}

/** Closes what the owner approved for a paired agent, going on with a close that was cut short. */
export async function runApprovedCloses(
  context: Pick<Context, 'projects' | 'sessions'>,
  db: WorkstreamsDb,
  closer: WorkstreamClose,
  projectKeys: readonly string[],
  deadline: number
): Promise<void> {
  for (const projectKey of projectKeys) {
    // an older release could have archived the workstream without ending the approval
    for (const ws of db.listWorkstreams(projectKey, {
      includeArchived: true,
      includeRestricted: true
    })) {
      const decision = ws.decisions.find((entry) => entry.closeRequest?.run?.state === 'approved')
      const request = decision?.closeRequest
      if (!decision || !request?.run || isCloseInFlight(ws.id)) {
        continue
      }
      if (Date.now() >= deadline) {
        return
      }
      await runApprovedClose(
        context,
        db,
        closer,
        ws,
        decision,
        { request, run: request.run },
        deadline
      )
    }
  }
}

/** Tells the owner, wherever they answered, when an approved close did not go through. */
export async function reportUnfinishedCloses(
  context: Pick<Context, 'contracts' | 'ownerApprovals'>,
  db: WorkstreamsDb,
  projectKey: string,
  deadline: number
): Promise<void> {
  if (context.contracts?.['ownerApprovals.updates'] !== 1) {
    return
  }
  for (const ws of db.listWorkstreams(projectKey, { includeRestricted: true })) {
    for (const decision of ws.decisions) {
      const run = decision.closeRequest?.run
      const operationId = `close-result:${decision.id}`
      if (
        (run?.state !== 'not_closed' && run?.state !== 'partly_closed') ||
        Date.now() - run.approvedAt > 2 * CLOSE_ANSWER_STANDS_MS ||
        db.getReceipt(projectKey, operationId)
      ) {
        continue
      }
      if (Date.now() >= deadline) {
        return
      }
      const title =
        run.state === 'not_closed'
          ? `"${ws.name.slice(0, 120)}" was not closed`
          : `"${ws.name.slice(0, 120)}" was only partly closed`
      try {
        const result = await context.ownerApprovals.submit({
          operationId,
          projectKey,
          correlationId: operationId,
          question: `${title}\n\n${(run.reason ?? 'Quirky could not finish.').slice(0, 1_000)}`,
          informational: true
        })
        db.saveReceipt(projectKey, operationId, 'close.result', result, Date.now())
      } catch (error) {
        console.error('Could not report an unfinished close', ws.id, error)
      }
    }
  }
}
