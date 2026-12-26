import { z } from 'zod'
import type { ObservedCost } from '../pipeline-run-client'
import type { ObservedRun } from '../store/run-observations'

export const DAY_MS = 86_400_000
// A paired phone accepts at most 128 KiB per answer.
export const OVERVIEW_RUN_LIMIT = 150
const OVERVIEW_REVISION_LIMIT = 50
export const PERIOD_DAYS = { day: 1, week: 7, month: 30, quarter: 90 } as const

export const overviewFilter = z.strictObject({
  pipelineId: z.string().max(128).optional(),
  definitionKey: z.string().max(400).optional(),
  status: z.enum(['running', 'completed', 'stopped']).optional(),
  period: z.enum(['day', 'week', 'month', 'quarter']).optional(),
  /** Without one, experiments stay out so that they cannot raise delivery counts. */
  purpose: z
    .union([
      z.strictObject({ group: z.enum(['delivery', 'unlabelled', 'experiment']) }),
      z.strictObject({ experiment: z.string().max(64) })
    ])
    .optional()
})
export type OverviewFilter = z.infer<typeof overviewFilter>

export type RunPurpose =
  | { group: 'delivery' }
  | { group: 'unlabelled' }
  | { group: 'experiment'; name: string }

/** A label this version does not know is still a label, so it never counts as a delivery. */
export function runPurpose(purpose: string | null): RunPurpose {
  if (purpose === null || purpose === 'unknown') {
    return { group: 'unlabelled' }
  }
  return purpose === 'delivery' ? { group: 'delivery' } : { group: 'experiment', name: purpose }
}

export type CostTotal = {
  totals: { currency: string | null; micros: string }[]
  quality: ObservedCost['quality']
  priced: number
  unpriced: number
}

export type RunMeasures = {
  runs: number
  running: number
  completed: number
  stopped: number
  interventions: { count: number; counted: number; uncounted: number }
  duration: { medianMs: number | null; measured: number; unmeasured: number }
  cost: CostTotal
}

/** What a charge has when nobody gave its amount. */
export const NO_COST: ObservedCost = { currency: null, micros: null, quality: 'unavailable' }

/** Currencies are never added together, and a missing charge makes the total partial instead of zero. */
export function totalCost(costs: readonly ObservedCost[]): CostTotal {
  const totals = new Map<string | null, bigint>()
  let priced = 0
  for (const { currency, micros } of costs) {
    if (micros !== null) {
      priced += 1
      totals.set(currency, (totals.get(currency) ?? 0n) + BigInt(micros))
    }
  }
  const qualities = new Set(costs.map((cost) => cost.quality))
  const incomplete =
    priced < costs.length || qualities.has('partial') || qualities.has('unavailable')
  const known = qualities.has('estimated') ? 'estimated' : 'reported'
  return {
    totals: [...totals]
      .map(([currency, micros]) => ({ currency, micros: micros.toString() }))
      .sort((a, b) => (a.currency ?? '').localeCompare(b.currency ?? '')),
    quality: priced === 0 ? 'unavailable' : incomplete ? 'partial' : known,
    priced,
    unpriced: costs.length - priced
  }
}

export function median(values: readonly number[]): number | null {
  const sorted = values.toSorted((a, b) => a - b)
  const upper = sorted[Math.floor(sorted.length / 2)]
  const lower = sorted[Math.ceil(sorted.length / 2) - 1]
  return upper === undefined || lower === undefined ? null : (lower + upper) / 2
}

export function runDurationMs(run: Pick<ObservedRun, 'startedMs' | 'finishedMs'>): number | null {
  return run.startedMs === null || run.finishedMs === null || run.finishedMs < run.startedMs
    ? null
    : run.finishedMs - run.startedMs
}

export function measureRuns(runs: readonly ObservedRun[]): RunMeasures {
  const withStatus = (status: ObservedRun['status']) =>
    runs.filter((run) => run.status === status).length
  const running = withStatus('running')
  const durations = runs.map(runDurationMs).filter((duration) => duration !== null)
  const fullyCounted = runs.filter(
    (run) => run.detailState === 'loaded' && !run.detailTruncated
  ).length
  return {
    runs: runs.length,
    running,
    completed: withStatus('completed'),
    stopped: withStatus('stopped'),
    interventions: {
      count: runs.reduce((sum, run) => sum + (run.interventions ?? 0), 0),
      counted: fullyCounted,
      uncounted: runs.length - fullyCounted
    },
    duration: {
      medianMs: median(durations),
      measured: durations.length,
      unmeasured: runs.length - running - durations.length
    },
    cost: totalCost(runs.map((run) => run.cost))
  }
}

export function definitionKey({ definition }: Pick<ObservedRun, 'definition'>): string {
  return `${definition.id}@${definition.revision}:${definition.digest}`
}

function matchesPurpose(run: ObservedRun, wanted: OverviewFilter['purpose']): boolean {
  const purpose = runPurpose(run.purpose)
  if (!wanted) {
    return purpose.group !== 'experiment'
  }
  if ('experiment' in wanted) {
    return purpose.group === 'experiment' && purpose.name === wanted.experiment
  }
  return purpose.group === wanted.group
}

function countPurposes(runs: readonly ObservedRun[]) {
  const experiments = new Map<string, number>()
  const counts = { delivery: 0, unlabelled: 0 }
  for (const run of runs) {
    const purpose = runPurpose(run.purpose)
    if (purpose.group === 'experiment') {
      experiments.set(purpose.name, (experiments.get(purpose.name) ?? 0) + 1)
    } else {
      counts[purpose.group] += 1
    }
  }
  return {
    ...counts,
    experiments: [...experiments]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => a.name.localeCompare(b.name))
  }
}

/** Keeps the most recently used revisions, given runs newest first. */
function groupByDefinition(runs: readonly ObservedRun[]) {
  const groups = new Map<string, { latest: ObservedRun; runs: ObservedRun[] }>()
  for (const run of runs) {
    const key = definitionKey(run)
    const group = groups.get(key)
    if (group) {
      group.runs.push(run)
    } else {
      groups.set(key, { latest: run, runs: [run] })
    }
  }
  const revisions = [...groups]
    .slice(0, OVERVIEW_REVISION_LIMIT)
    .map(([key, group]) => ({
      key,
      pipelineId: group.latest.pipelineId,
      pipelineName: group.latest.pipelineName,
      revision: group.latest.definition.revision,
      digest: group.latest.definition.digest,
      runs: group.runs
    }))
    .sort((a, b) => a.pipelineName.localeCompare(b.pipelineName) || b.revision - a.revision)
  return { revisions, count: groups.size }
}

/** Expects runs newest first, which is how the store returns them. */
export function buildOverview(
  runs: readonly ObservedRun[],
  filter: OverviewFilter,
  now: number,
  limit: number
) {
  const since = filter.period ? now - PERIOD_DAYS[filter.period] * DAY_MS : null
  const inScope = runs.filter(
    (run) =>
      (filter.pipelineId === undefined || run.pipelineId === filter.pipelineId) &&
      (filter.definitionKey === undefined || definitionKey(run) === filter.definitionKey) &&
      (filter.status === undefined || run.status === filter.status) &&
      (since === null || (run.startedMs !== null && run.startedMs >= since))
  )
  const selected = inScope.filter((run) => matchesPurpose(run, filter.purpose))
  const pipelines = new Map<string, string>()
  for (const { pipelineId, pipelineName } of runs) {
    if (!pipelines.has(pipelineId)) {
      pipelines.set(pipelineId, pipelineName)
    }
  }
  const choices = groupByDefinition(
    runs.filter((run) => filter.pipelineId === undefined || run.pipelineId === filter.pipelineId)
  )
  const byDefinition = groupByDefinition(selected)
  return {
    observedRuns: runs.length,
    choices: {
      pipelines: [...pipelines].map(([id, name]) => ({ id, name })),
      definitions: choices.revisions.map(({ runs: _runs, ...definition }) => definition),
      experiments: countPurposes(runs).experiments.map(({ name }) => name)
    },
    purposes: countPurposes(inScope),
    measures: measureRuns(selected),
    byDefinition: byDefinition.revisions.map(({ runs: grouped, ...definition }) => ({
      ...definition,
      measures: measureRuns(grouped)
    })),
    matchingDefinitions: byDefinition.count,
    runs: selected.slice(0, limit).map((run) => ({
      runId: run.runId,
      pipelineName: run.pipelineName,
      status: run.status,
      definition: { revision: run.definition.revision, digest: run.definition.digest },
      purpose: runPurpose(run.purpose),
      parentRunId: run.parentRunId,
      parentAttempt: run.parentAttempt,
      startedAt: run.startedAt,
      durationMs: runDurationMs(run),
      cost: run.cost
    })),
    canShowMore: limit < Math.min(selected.length, OVERVIEW_RUN_LIMIT),
    matching: selected.length
  }
}
