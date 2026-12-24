import type { Context } from '@quirky/plugin-sdk'
import type { WorkstreamsDb } from '../store/workstreams-db'
import { parseDecisionCorrelationId } from './workstream-decision-dispatch'
import type { WorkstreamDecisions } from './workstream-decisions'

const PAGE_SIZE = 50
const MAX_PAGES_PER_TICK = 2

type Resolution = Awaited<ReturnType<Context['ownerApprovals']['changes']>>['items'][number]

/** Returns whether the answer settled a decision; anything else it can never apply returns false. */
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
    role: 'owner'
  })
  return result.ok
}

/**
 * Applies the owner's resolutions in order. The returned cursor never passes one that failed, so the
 * next tick starts there. A cursor from before a host restart is replayed from the start by the
 * host, which is safe because a settled or reopened decision rejects the replay.
 */
export async function applyOwnerResolutions(input: {
  db: WorkstreamsDb
  decisions: WorkstreamDecisions
  ownerApprovals: Pick<Context['ownerApprovals'], 'changes'>
  projectKey: string
  cursor: string | undefined
  shouldStop: () => boolean
}): Promise<{ cursor: string | null; settled: number; remaining: boolean }> {
  const { db, decisions, ownerApprovals, projectKey, shouldStop } = input
  let cursor = input.cursor
  let settled = 0
  const stopped = (remaining: boolean) => ({ cursor: cursor ?? null, settled, remaining })
  for (let pages = 0; pages < MAX_PAGES_PER_TICK; pages += 1) {
    const requested = cursor
    const page = await ownerApprovals
      .changes({ projectKey, cursor: requested, limit: PAGE_SIZE })
      .catch(() => null)
    if (!page) {
      return stopped(false)
    }
    if (page.items.length === 0) {
      // the host answers null only when it restarted and holds nothing for this project
      return { cursor: page.cursor, settled, remaining: false }
    }
    for (const item of page.items) {
      if (shouldStop()) {
        return stopped(true)
      }
      try {
        if (await applyResolution(db, decisions, projectKey, item)) {
          settled += 1
        }
      } catch (error) {
        console.error('Could not apply an owner answer', projectKey, item.correlationId, error)
        return stopped(false)
      }
      cursor = item.cursor
    }
    cursor = page.cursor ?? cursor
    if (!page.cursor || page.cursor === requested) {
      return stopped(false)
    }
  }
  return stopped(true)
}
