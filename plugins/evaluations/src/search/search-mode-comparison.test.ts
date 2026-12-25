import { expect, it } from 'vitest'
import { canonicalDigest } from '../evidence/canonical-digest'
import {
  compareSearchModes,
  summarizeSearchRun,
  type SearchModePair,
  type SearchRunSummary
} from './search-mode-comparison'
import {
  artifact,
  digest,
  objectiveWith,
  PARALLEL,
  POLICY,
  startSearch
} from './search-scenario.fixture'

const [recall] = objectiveWith().metrics
const policy = { spendTolerance: 0.05, minimumObjectives: 5, confidence: 0.95 }

const run = (
  index: number,
  workers: number,
  best: number,
  changes: Partial<SearchRunSummary> = {}
): SearchRunSummary => ({
  searchId: `search-${index}-${workers}`,
  objectiveDigest: canonicalDigest('objective', index),
  seed: 'seed',
  targetMetricId: 'recall',
  workers,
  costMicros: 1000,
  costQuality: 'reported',
  elapsedMs: workers === 1 ? 900 : 300,
  viableDigests: [digest('a')],
  best: { low: best, high: best },
  evidence: {
    id: `report-${index}-${workers}`,
    digest: null,
    quality: 'reported',
    partition: 'validation',
    nature: 'measured',
    origin: 'independent',
    observedAt: 1
  },
  ...changes
})
const pairs = (
  count: number,
  gain: number,
  parallel: Partial<SearchRunSummary> = {}
): SearchModePair[] =>
  Array.from({ length: count }, (_, index) => ({
    sequential: run(index, 1, 0.3),
    parallel: run(index, 4, 0.3 + gain, parallel)
  }))
const compare = (entries: SearchModePair[]) => {
  const { recommendation, omittedPairs, reasons } = compareSearchModes(entries, recall, policy)
  return [recommendation, omittedPairs, [...new Set(reasons.map(({ code }) => code))]]
}

it('recommends several workers only for a supported gain at equal spend', () => {
  expect(compareSearchModes(pairs(20, 0.6), recall, policy)).toMatchObject({
    recommendation: 'parallel',
    elapsedMs: { sequential: 18_000, parallel: 6000 },
    costMicros: { sequential: 20_000, parallel: 20_000 },
    uniqueViable: { sequential: 20, parallel: 20 },
    objectives: 20
  })
})

it('keeps one worker when it does better, when nothing differs and when too little was tried', () => {
  expect(compare(pairs(20, -0.2))).toEqual(['sequential', 0, ['parallel_gain_not_supported']])
  expect(compare(pairs(20, 0))).toEqual(['sequential', 0, ['parallel_gain_not_supported']])
  expect(compare(pairs(3, 0.6))).toEqual([
    'sequential',
    0,
    ['objectives_short', 'parallel_gain_not_supported']
  ])
})

it.each<[string, Partial<SearchRunSummary>]>([
  ['spend_not_equal', { costMicros: 1200 }],
  ['spend_unknown', { costMicros: null }],
  ['spend_unknown', { costQuality: 'partial' }],
  ['pair_not_matched', { seed: 'other' }],
  ['metric_mismatch', { targetMetricId: 'cost' }],
  ['value_out_of_range', { best: { low: 5, high: 5 } }],
  ['run_malformed', { best: { low: 0.9, high: 0.1 } }],
  ['worker_counts_wrong', { workers: 1 }],
  [
    'evidence_not_independent',
    { evidence: { ...run(0, 4, 0).evidence, partition: 'development' } }
  ],
  ['evidence_simulated', { evidence: { ...run(0, 4, 0).evidence, nature: 'simulated' } }]
])('leaves out a pair with %s', (code, changes) => {
  const [recommendation, omitted, reasons] = compare(pairs(20, 0.6, changes))
  expect([recommendation, omitted]).toEqual(['sequential', 20])
  expect(reasons).toContain(code)
})

it('recommends nothing on an amount without a ceiling, or once a run went past it', () => {
  const cost = { ...recall, id: 'cost', unit: 'usd-micros', direction: 'minimize' as const }
  const amount = { ...cost, category: 'cost' as const, limit: null, range: { min: 0, max: 1_000 } }
  const saves = (index: number, best: number): SearchModePair => ({
    sequential: run(index, 1, 0, { targetMetricId: 'cost', best: { low: 900, high: 900 } }),
    parallel: run(index, 4, 0, { targetMetricId: 'cost', best: { low: best, high: best } })
  })
  const cheap = Array.from({ length: 20 }, (_, index) => saves(index, 100))
  const recommend = (entries: SearchModePair[], range: typeof amount.range | null) =>
    compareSearchModes(entries, { ...amount, range }, policy).recommendation
  expect(recommend(cheap, amount.range)).toBe('parallel')
  expect(recommend(cheap, null)).toBe('sequential')
  expect(recommend([...cheap, saves(20, 1_500)], amount.range)).toBe('sequential')
})

it('counts an objective once however many seeds it was run with', () => {
  const seeds = Array.from({ length: 20 }, (_, index) => {
    const seed = `seed-${index}`
    return { sequential: run(0, 1, 0.3, { seed }), parallel: run(0, 4, 0.9, { seed }) }
  })
  expect(compareSearchModes(seeds, recall, policy)).toMatchObject({
    recommendation: 'sequential',
    objectives: 1
  })
})

it('lets an omitted pair widen the result instead of vanishing', () => {
  const kept = compareSearchModes(pairs(20, 0.6), recall, policy)
  const missing = Array.from({ length: 20 }, (_, index) => ({
    sequential: run(100 + index, 1, 0.3),
    parallel: run(100 + index, 4, 0.9, { costMicros: null })
  }))
  const widened = compareSearchModes([...pairs(20, 0.6), ...missing], recall, policy)
  expect(kept.recommendation).toBe('parallel')
  expect(widened.recommendation).toBe('sequential')
})

it('compares finished searches that spent the same, and one of each settles nothing', () => {
  const recalls = [0.88, 0.9, 0.7, 0.95]
  const finish = (policy: object, stoppedAt: number) => {
    const search = startSearch(objectiveWith(), policy)
    for (let done = 0; done < recalls.length;) {
      for (const id of search.plan()) {
        search.dispatch(id)
        search.draft(id, artifact(`draft ${done}`))
        search.startScoring(id)
        search.score(id, { recall: recalls[done], cost: 1000 })
        done += 1
      }
    }
    search.stop(stoppedAt)
    search.freeze(stoppedAt)
    const { best, evidence } = run(0, search.state.policy.workers, 0.95)
    return summarizeSearchRun(search.inputs.objective, search.state, { best, evidence })
  }
  const pair = { sequential: finish(POLICY, 40), parallel: finish(PARALLEL, 20) }
  expect(compareSearchModes([pair], recall, policy)).toMatchObject({
    recommendation: 'sequential',
    elapsedMs: { sequential: 40, parallel: 20 },
    costMicros: { sequential: 480, parallel: 480 },
    uniqueViable: { sequential: 3, parallel: 3 },
    omittedPairs: 0
  })
})

it('gives the same answer in any order when one pair was reported twice and differs', () => {
  const good = pairs(20, 0.6)
  const bad = pairs(20, -0.2)
  for (const entries of [
    [...good, ...bad],
    [...bad, ...good]
  ]) {
    expect(compare(entries)).toEqual([
      'sequential',
      40,
      ['pair_conflict', 'objectives_short', 'parallel_gain_not_supported']
    ])
  }
  expect(compare([...good, ...good])).toEqual(['parallel', 20, ['parallel_gain_supported']])
})

it('refuses a policy that would let unequal spend or weak evidence through', () => {
  for (const changes of [{ spendTolerance: Number.NaN }, { confidence: 0.1 }]) {
    expect(() => compareSearchModes(pairs(20, 0.6), recall, { ...policy, ...changes })).toThrow()
  }
})
