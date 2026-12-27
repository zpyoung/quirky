import { z } from 'zod'
import { actorSchema, type Actor } from '../evidence/evidence-records'
import { DAY_MS } from '../overview/run-overview'
import type { EvaluationRecords, StateKey } from '../records/evaluation-records'
import { analysisCatalog } from './analysis-record'
import { lookForPatterns } from './pattern-analysis'
import { catalogEntries } from './record-catalog'
import { hasCompleteSources, type AnalysisSnapshot } from './run-observation'

export const ANALYSIS_SCHEDULE = 'analysis-schedule'
const WEEK_MS = 7 * DAY_MS
const WINDOW_WEEKS = 12

const scheduleSchema = z.strictObject({
  version: z.literal(1),
  /** Who decided it last. */
  by: actorSchema
})

const keyOf = (projectKey: string): StateKey => ({
  projectKey,
  kind: ANALYSIS_SCHEDULE,
  stateId: 'weekly'
})

/** Off until a person turns it on. */
export const isScheduleOn = (records: EvaluationRecords, projectKey: string): boolean =>
  records.state(keyOf(projectKey))?.isOpen ?? false

export function setSchedule(
  records: EvaluationRecords,
  projectKey: string,
  { on, by }: { on: boolean; by: Actor },
  now: number
): void {
  const key = keyOf(projectKey)
  const state = scheduleSchema.parse({ version: 1, by })
  records.transaction(() => {
    const stored = records.state(key)
    if (stored !== null) {
      records.saveState(key, stored.revision, { state, isOpen: on, at: now })
    } else if (on) {
      records.openState(key, { documentDigest: null, state, at: now })
    }
  })
}

/**
 * Looks once at each week that has ended, and only with every run read: another look at the same
 * weeks until something is confirmed would prove nothing.
 */
/** Trace completeness is judged per pattern when support is assessed, not here. */
function hasCompletePipelineSources(snapshot: AnalysisSnapshot | null): boolean {
  return (
    snapshot !== null &&
    hasCompleteSources({
      ...snapshot,
      sources: snapshot.sources.filter(({ id }) => id !== 'pi-bolt.traces')
    })
  )
}

export function startWeekly(
  records: EvaluationRecords,
  projectKey: string,
  observe: () => AnalysisSnapshot | null,
  now: number
): void {
  const stored = records.state(keyOf(projectKey))
  if (!stored?.isOpen) {
    return
  }
  const to = Math.floor(now / WEEK_MS) * WEEK_MS
  const window = { from: to - WINDOW_WEEKS * WEEK_MS, to }
  const hasLooked = catalogEntries(records, projectKey, analysisCatalog).some(
    (entry) => entry.trigger === 'scheduled' && entry.window.to === to
  )
  const observed = hasLooked ? null : observe()
  if (observed !== null && hasCompletePipelineSources(observed)) {
    const requestedBy = scheduleSchema.parse(stored.state).by
    lookForPatterns(
      records,
      projectKey,
      observed,
      { trigger: 'scheduled', requestedBy, window },
      now
    )
  }
}
