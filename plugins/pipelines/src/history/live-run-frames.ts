import type { ResourceProviderFrame, ResourceProviderRequest } from '@quirky/plugin-sdk'
import { resolveResourceResume } from '@quirky/plugin-sdk/live-resources'
import { RUN_LIVE_EPOCH } from '../store/run-live-positions'
import type { PipelinesDb } from '../store/pipelines-db'
import { readLiveRunRecords, type LiveRunRecords, type LiveRunType } from './live-run-records'
import type { RunHistoryStore } from './run-history'
import { usageCheckedAt } from './usage-recheck'

/** The job reads usage every minute, so costs this far behind mean that it isn't getting through. */
export const USAGE_LATE_MS = 5 * 60_000

type Condition = Pick<
  Extract<ResourceProviderFrame, { kind: 'snapshot' }>,
  'freshness' | 'coverage' | 'health'
>

function conditionOf(
  { cost, startedAt }: LiveRunRecords,
  checkedAt: number | null,
  now: number
): Condition {
  const isCostMissing = cost?.quality === 'partial' || cost?.quality === 'unavailable'
  const isLate =
    cost !== null &&
    now - Math.max(checkedAt ?? 0, Date.parse(startedAt ?? '') || 0) > USAGE_LATE_MS
  return {
    freshness: { observedAt: now, staleAt: null },
    coverage: isCostMissing
      ? { state: 'partial', missing: ['cost.micros'] }
      : { state: 'complete', missing: [] },
    health: isLate
      ? { state: 'degraded', reason: 'usage_late' }
      : { state: 'healthy', reason: null }
  }
}

/**
 * Answers one live read from the saved run alone. Nothing is kept for a reader, and usage is never
 * read from the host here, so neither cost grows with the number of readers.
 */
export function readLiveRun(
  store: PipelinesDb,
  history: RunHistoryStore,
  projectKey: string,
  { type, key, schema, since }: Omit<ResourceProviderRequest, 'type'> & { type: LiveRunType },
  now = Date.now()
): ResourceProviderFrame {
  return store.read(() => {
    const found = readLiveRunRecords(store, history, projectKey, type, key)
    const epoch = store.getMeta(RUN_LIVE_EPOCH)
    if (!found || epoch === null) {
      return { kind: 'missing' }
    }
    const { revision, records } = found
    const cursor = { schema, epoch, revision }
    const condition = conditionOf(found, usageCheckedAt(store, projectKey), now)
    const recordsAfter = (base: number) =>
      records.flatMap(({ id, value, position }) => (position > base ? [{ id, value }] : []))
    // Positions are never pruned, so any cursor of this epoch can continue.
    const resume = since && resolveResourceResume({ epoch, revision, oldestRevision: 0 }, since)
    if (resume?.ok) {
      const base = resume.afterRevision
      return {
        ...condition,
        kind: 'change',
        base,
        cursor,
        changed: recordsAfter(base),
        removed: []
      }
    }
    return {
      ...condition,
      kind: 'snapshot',
      reset: resume ? resume.reset : null,
      cursor,
      records: records.map(({ id, value }) => ({ id, value }))
    }
  })
}
