import type { Context } from '@quirky/plugin-sdk'
import type { WorkstreamsDb } from '../store/workstreams-db'
import { parseDecisionCorrelationId } from './workstream-decision-dispatch'
import { WorkstreamDecisions } from './workstream-decisions'
import { withinSyncDeadline } from './workstream-sync-deadline'

const PAGE_SIZE = 50
const MAX_PAGES_PER_TICK = 2
const SETTLE_SYNC_MS = 5_000

type Resolution = Awaited<ReturnType<Context['ownerApprovals']['changes']>>['items'][number]

/**
 * Returns whether the answer settled a decision; false for one it can never apply. Throws when a
 * retry may succeed.
 */
async function applyResolution(
  db: WorkstreamsDb,
  decisions: WorkstreamDecisions,
  projectKey: string,
  item: Resolution
): Promise<boolean> {
  if (item.state !== 'answered') {
    return false
  }
  const { decisionId, generation } = parseDecisionCorrelationId(item.correlationId)
  const ws = db
    .listWorkstreams(projectKey, { includeRestricted: true })
    .find((entry) => entry.decisions.some((d) => d.id === decisionId && d.state !== 'settled'))
  const decision = ws?.decisions.find((entry) => entry.id === decisionId)
  if (
    !ws ||
    !decision ||
    ws.status === 'closing' ||
    ws.status === 'archived' ||
    decision.withdrawnByCloseAt !== undefined
  ) {
    return false
  }
  const result = await decisions.settleDecision({
    projectKey,
    workstreamId: ws.id,
    decisionId,
    expectedEpoch: decision.lifecycleEpoch,
    expectedGeneration: generation,
    optionId: item.optionId,
    text: item.text,
    actor: item.actor ?? 'owner',
    role: 'owner',
    acceptedAt: item.resolvedAt
  })
  return result.ok
}

/**
 * Applies the owner's resolutions in order. The returned cursor never passes one that failed, so the
 * next tick starts there. A cursor from before a host restart is replayed from the start by the
 * host, which is safe because a settled or reopened decision rejects the replay. With
 * `acknowledge`, the host keeps each answer until it is confirmed here, after it is committed.
 */
export async function applyOwnerResolutions(input: {
  db: WorkstreamsDb
  decisions: WorkstreamDecisions
  ownerApprovals: Pick<Context['ownerApprovals'], 'changes'>
  /** Only when the host offers ownerApprovals.acknowledge@1. */
  acknowledge?: Context['ownerApprovals']['acknowledge']
  projectKey: string
  cursor: string | undefined
  shouldStop: () => boolean
  /** Defaults to the tick's share of one run. */
  maxPages?: number
}): Promise<{ cursor: string | null; settled: number; remaining: boolean }> {
  const { db, decisions, ownerApprovals, acknowledge, projectKey, shouldStop } = input
  let cursor = input.cursor
  let settled = 0
  const stopped = (remaining: boolean) => ({ cursor: cursor ?? null, settled, remaining })
  let applied: string[] = []
  /** On failure the cursor goes back, so these answers are read and confirmed again. */
  const confirm = async (before: string | undefined): Promise<boolean> => {
    if (!acknowledge || applied.length === 0) {
      return true
    }
    try {
      await acknowledge({ projectKey, deliveryIds: applied })
      return true
    } catch (error) {
      console.error('Could not acknowledge owner answers', projectKey, error)
      cursor = before
      return false
    }
  }
  for (let pages = 0; pages < (input.maxPages ?? MAX_PAGES_PER_TICK); pages += 1) {
    const requested = cursor
    const page = await ownerApprovals
      .changes({
        projectKey,
        cursor: requested,
        limit: PAGE_SIZE,
        ...(acknowledge ? { acknowledges: true as const } : {})
      })
      .catch(() => null)
    if (!page) {
      return stopped(false)
    }
    if (page.items.length === 0) {
      // the host answers null only when it restarted and holds nothing for this project
      return { cursor: page.cursor, settled, remaining: false }
    }
    applied = []
    for (const item of page.items) {
      if (shouldStop()) {
        await confirm(requested)
        return stopped(true)
      }
      try {
        if (await applyResolution(db, decisions, projectKey, item)) {
          settled += 1
        }
      } catch (error) {
        console.error('Could not apply an owner answer', projectKey, item.correlationId, error)
        await confirm(requested)
        return stopped(false)
      }
      if (item.deliveryId) {
        applied.push(item.deliveryId)
      }
      cursor = item.cursor
    }
    if (!(await confirm(requested))) {
      return stopped(false)
    }
    cursor = page.cursor ?? cursor
    if (!page.cursor || page.cursor === requested) {
      return stopped(false)
    }
  }
  return stopped(true)
}

/**
 * Run before settling here, so an answer the host already accepted wins. Best effort: one accepted
 * after this read can still lose, and a host that can't be read in time doesn't block the answer.
 * Saves only; the caller's settle or the job delivers, so a stuck delivery can't hold this up.
 */
export async function applyAcceptedOwnerAnswers(
  context: Context,
  db: WorkstreamsDb,
  projectKey: string
): Promise<void> {
  const { ownerApprovals } = context
  if (!ownerApprovals) {
    return
  }
  const deadline = Date.now() + SETTLE_SYNC_MS
  await applyOwnerResolutions({
    db,
    decisions: new WorkstreamDecisions(db, {}),
    ownerApprovals: {
      changes: (input) => withinSyncDeadline(deadline, () => ownerApprovals.changes(input))
    },
    ...(context.contracts?.['ownerApprovals.acknowledge'] === 1
      ? {
          acknowledge: (input) =>
            withinSyncDeadline(deadline, async () => {
              if (!ownerApprovals.acknowledge) {
                throw new Error('owner_approvals_unavailable')
              }
              return ownerApprovals.acknowledge(input)
            })
        }
      : {}),
    projectKey,
    cursor: undefined,
    // the answer may sit behind hundreds of kept withdrawn and expired entries
    maxPages: Number.POSITIVE_INFINITY,
    shouldStop: () => Date.now() >= deadline
  })
}
