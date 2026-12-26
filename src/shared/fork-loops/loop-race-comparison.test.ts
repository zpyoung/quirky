import { describe, expect, it } from 'vitest'
import type {
  ComparisonCandidate,
  ObjectiveComparison,
  ObjectiveMeasurement
} from '../../packages/plugin-sdk/objective-comparison'
import {
  MATCHED_RUN_FIXTURES,
  type MatchedRun
} from '../../packages/plugin-sdk/parallel-attempt-fixtures'
import { compareRaceModes, raceGain, type MatchedRace } from './loop-race-comparison'

const candidate = (
  id: string,
  metrics: Record<string, ObjectiveMeasurement>
): ComparisonCandidate => ({
  version: 1,
  id,
  parentId: null,
  withdrawn: null,
  basis: {},
  constraints: [],
  metrics
})

function matched(run: MatchedRun): MatchedRace {
  return {
    startContents: run.start,
    objectiveRevision: Number(run.objective.split(':')[1]),
    environment: run.environment,
    config: {
      approaches: run.workers.map((model) => ({
        agent: 'claude',
        model,
        effort: null,
        hint: null
      })),
      workerMinutes: 10,
      workerCostUsd: run.shareMicros / 1_000_000
    },
    spentUsd: run.spentMicros === null ? null : run.spentMicros / 1_000_000,
    best: run.result && candidate('best', run.result)
  }
}

const VERDICTS = {
  parallel: 'race-better',
  sequential: 'sequential-better',
  same: 'same',
  inconclusive: 'inconclusive'
} as const

describe('a race against the same work one at a time', () => {
  it.each(MATCHED_RUN_FIXTURES)('$name', ({ metrics, parallel, sequential, expected }) => {
    const rules = { metrics }
    expect(compareRaceModes(rules, matched(parallel), matched(sequential)).verdict).toBe(
      VERDICTS[expected]
    )
  })

  it('names what was better, and every reason a pair proves nothing', () => {
    const wins = MATCHED_RUN_FIXTURES.find(({ expected }) => expected === 'sequential')
    if (!wins) {
      throw new Error('no fixture where one at a time wins')
    }
    const [race, sequential] = [matched(wins.parallel), matched(wins.sequential)]
    expect(compareRaceModes(wins, race, sequential)).toEqual({
      verdict: 'sequential-better',
      metrics: ['size']
    })
    expect(
      compareRaceModes(wins, { ...race, spentUsd: null, environment: null }, sequential)
    ).toEqual({ verdict: 'inconclusive', doubts: ['different-machine', 'cost-unknown'] })
  })
})

describe('what a race gained', () => {
  const comparison: ObjectiveComparison = {
    version: 1,
    id: 'race',
    revision: 'r1',
    basis: {},
    constraints: [],
    metrics: [{ id: 'size', unit: 'KB', direction: 'minimize', tolerance: 1, limit: null }],
    uncertainty: 'supported-only'
  }
  const sized = (id: string, value: number) =>
    candidate(id, {
      size: { value, unit: 'KB', uncertainty: null, samples: 1, reason: null, evidence: [] }
    })
  const start = sized('start', 100)
  const best = sized('second', 80)
  const second = { lane: 2, candidate: best, selectable: true }
  const gain = (change: Partial<Parameters<typeof raceGain>[0]>) =>
    raceGain({
      comparison,
      start,
      results: [second],
      unchangedLanes: [],
      best,
      spentUsd: 1,
      elapsedMs: 5,
      ...change
    })

  it('shows what the extra workers bought over the first one alone', () => {
    const first = { lane: 1, candidate: sized('first', 80.5), selectable: false }
    expect(gain({ results: [first, second] })).toMatchObject({
      overStart: [{ id: 'size', from: 100, to: 80, relation: 'better' }],
      overFirst: [{ id: 'size', from: 80.5, to: 80, relation: 'equal' }],
      distinct: 2,
      passing: 1
    })
  })

  it('reads a first worker that changed nothing as the start, and an unknown one as unknown', () => {
    expect(gain({ unchangedLanes: [1] }).overFirst).toMatchObject([{ from: 100, to: 80 }])
    expect(gain({}).overFirst).toBeNull()
  })

  it('claims no gain when no result was selected', () => {
    expect(gain({ best: null, unchangedLanes: [1] })).toMatchObject({
      overStart: null,
      overFirst: null
    })
  })
})
