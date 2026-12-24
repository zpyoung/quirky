import { describe, expect, it } from 'vitest'
import { fixtureRun, fixtureStage } from '../contracts/run-history-fixture'
import type { ProviderRun, ProviderStage } from '../pipeline-run-client'
import { EvaluationsDb } from '../store/evaluations-db'
import { RunObservations } from '../store/run-observations'
import { buildOverview, OVERVIEW_RUN_LIMIT, totalCost, type OverviewFilter } from './run-overview'

const project = 'project:p1'
const now = Date.parse('2026-08-20T00:00:00.000Z')
const usd = (micros: string, quality: ProviderRun['cost']['quality'] = 'reported') => ({
  currency: 'USD',
  micros,
  quality
})

function overviewOf(runs: ProviderRun[], filter: OverviewFilter = {}, stages?: ProviderStage[]) {
  const db = new EvaluationsDb(null)
  try {
    const observations = new RunObservations(db)
    observations.commitRuns(project, runs)
    for (const run of stages ? runs : []) {
      observations.commitDetail(project, { run, stages: stages ?? [], truncated: false }, now)
    }
    return buildOverview(observations.runs(project), filter, now, OVERVIEW_RUN_LIMIT)
  } finally {
    db.close()
  }
}

describe('the run overview', () => {
  it('counts one delivery however many workers replay its issue', () => {
    const delivery = fixtureRun('delivery', { purpose: 'delivery', cost: usd('5000000') })
    const before = overviewOf([delivery])
    const replays = ['a', 'b', 'c'].map((worker) =>
      fixtureRun(`replay-${worker}`, {
        purpose: 'replay',
        parentRunId: 'delivery',
        parentAttempt: { stageId: 'build', attempt: 2 },
        cost: usd('4000000')
      })
    )
    const after = overviewOf([delivery, ...replays, fixtureRun('tuning', { purpose: 'tuning-v9' })])

    expect(after.purposes).toEqual({
      delivery: 1,
      unlabelled: 0,
      experiments: [
        { name: 'replay', count: 3 },
        { name: 'tuning-v9', count: 1 }
      ]
    })
    expect(after.measures).toEqual(before.measures)
    expect(after.byDefinition).toEqual(before.byDefinition)

    const experiments = overviewOf([delivery, ...replays], { purpose: { experiment: 'replay' } })
    expect(experiments.measures).toMatchObject({
      runs: 3,
      cost: { totals: [{ currency: 'USD', micros: '12000000' }] }
    })
    expect(experiments.runs[0]).toMatchObject({
      parentRunId: 'delivery',
      parentAttempt: { stageId: 'build', attempt: 2 }
    })
  })

  it('shows runs without a purpose instead of calling them deliveries', () => {
    const runs = [fixtureRun('old'), fixtureRun('new', { purpose: 'delivery' })]
    expect(overviewOf(runs).purposes).toMatchObject({ delivery: 1, unlabelled: 1 })
    expect(overviewOf(runs).measures.runs).toBe(2)
    expect(overviewOf(runs, { purpose: { group: 'delivery' } }).runs).toMatchObject([
      { runId: 'new' }
    ])
    expect(overviewOf(runs, { purpose: { group: 'unlabelled' } }).runs).toMatchObject([
      { runId: 'old', purpose: { group: 'unlabelled' } }
    ])
  })

  it('never turns missing or mixed charges into one number', () => {
    expect(totalCost([])).toMatchObject({ totals: [], quality: 'unavailable' })
    expect(
      totalCost([
        usd('9007199254740993'),
        usd('1'),
        { currency: 'EUR', micros: '7', quality: 'estimated' },
        { currency: null, micros: null, quality: 'unavailable' }
      ])
    ).toEqual({
      totals: [
        { currency: 'EUR', micros: '7' },
        { currency: 'USD', micros: '9007199254740994' }
      ],
      quality: 'partial',
      priced: 3,
      unpriced: 1
    })
  })

  it('filters by pipeline, pinned definition, status and start time', () => {
    const finished = (runId: string, changes: Partial<ProviderRun>) =>
      fixtureRun(runId, {
        status: 'completed',
        startedAt: '2026-08-19T10:00:00.000Z',
        finishedAt: '2026-08-19T10:30:00.000Z',
        ...changes
      })
    const digest = 'b'.repeat(64)
    const runs = [
      finished('recent', {}),
      finished('edited', {
        definition: { kind: 'snapshot', id: 'feature', revision: 2, digest },
        finishedAt: '2026-08-19T10:10:00.000Z'
      }),
      finished('stopped', { status: 'stopped' }),
      finished('old', { startedAt: '2026-05-01T10:00:00.000Z', finishedAt: null }),
      finished('fix', { pipelineId: 'bug-fix', pipelineName: 'Bug fix' })
    ]
    const ids = (filter: OverviewFilter) =>
      overviewOf(runs, filter)
        .runs.map(({ runId }) => runId)
        .toSorted()
    expect(ids({ pipelineId: 'bug-fix' })).toEqual(['fix'])
    expect(ids({ definitionKey: `feature@2:${digest}` })).toEqual(['edited'])
    expect(ids({ status: 'stopped' })).toEqual(['stopped'])
    expect(ids({ period: 'week' })).toEqual(['edited', 'fix', 'recent', 'stopped'])

    const { measures } = overviewOf(runs, { pipelineId: 'feature' })
    expect(measures).toMatchObject({
      completed: 3,
      stopped: 1,
      duration: { medianMs: 30 * 60_000, measured: 3, unmeasured: 1 }
    })
  })

  it('counts every run and revision but lists only what a paired phone can receive', () => {
    const runs = Array.from({ length: 300 }, (_, index) =>
      fixtureRun(`run-${index}`, {
        definition: {
          kind: 'snapshot',
          id: 'feature',
          revision: index + 1,
          digest: index.toString(16).padStart(64, '0')
        }
      })
    )
    const overview = overviewOf(runs)
    expect(overview).toMatchObject({
      measures: { runs: 300 },
      matching: 300,
      matchingDefinitions: 300,
      canShowMore: false
    })
    expect(JSON.stringify(overview).length).toBeLessThan(120_000)
  })

  it('counts settled decisions except those the system settled, and marks runs it cannot count', () => {
    const decision = (id: string, state: string, by: string | null) => ({
      id,
      kind: 'approval',
      state,
      by,
      at: '2026-08-01T10:00:00.000Z',
      round: 1,
      optionId: null
    })
    const stages = [
      fixtureStage({
        decisions: [
          decision('a', 'settled', 'owner'),
          decision('b', 'settled', 'liaison'),
          decision('c', 'settled', 'system'),
          decision('d', 'pending', null)
        ]
      })
    ]
    expect(overviewOf([fixtureRun('run-1')], {}, stages).measures.interventions).toEqual({
      count: 2,
      counted: 1,
      uncounted: 0
    })
    expect(overviewOf([fixtureRun('run-1')]).measures.interventions).toEqual({
      count: 0,
      counted: 0,
      uncounted: 1
    })
  })
})
