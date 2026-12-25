import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { judgeObserve } from './observe-cost-decision.mjs'
import { decideWithoutDeclared, decideWorkloads, rankingReversals } from './workload-decision.mjs'

const committed = JSON.parse(
  readFileSync(new URL('./workload-rules.json', import.meta.url), 'utf8')
)
const SETS = Object.keys(committed.sets)
const NOTHING_LEFT = { stages: { afterTheDocumentedReclaim: { files: [] } } }
const erasedBytes = { sqlite: NOTHING_LEFT, duckdb: NOTHING_LEFT, trajectdb: NOTHING_LEFT }
const corpora = Object.fromEntries(SETS.map((set) => [set, { deliveryBytes: 1_000_000 }]))

/** Every arm takes `searchMs[arm]` for a search, a number or one by set, and 1 ms for the rest. */
function trialsWith(searchMs, change = () => ({})) {
  return SETS.flatMap((set) =>
    committed.schedule.arms.flatMap((arm) =>
      Array.from({ length: committed.schedule.rounds }, (_, round) => {
        const search = searchMs[arm] ?? searchMs[arm.replace('-control', '')]
        const trial = {
          set,
          arm,
          round,
          failure: null,
          samples: {
            liveWrites: [1],
            reconstruction: [{ ms: 1 }],
            search: [{ ms: search[set] ?? search }],
            diff: [{ ms: 1 }],
            costs: [{ ms: 1 }]
          },
          once: {
            openMs: 1,
            reopenMs: 1,
            maintenanceMs: 1,
            retentionMs: 1,
            eraseMs: 1,
            diskBytes: 1_000_000
          },
          memory: {
            liveWrites: 90,
            search: 100,
            reconstruction: 90,
            diff: 90,
            costs: 90,
            erase: 90
          }
        }
        return { ...trial, ...change(trial) }
      })
    )
  )
}

function decide(trials, { rules = committed, ...inputs } = {}) {
  return decideWorkloads({ rules, trials, corpora, erasedBytes, exportedSpans: null, ...inputs })
}

it('adopts a store that is enough faster only once real models made the traces', () => {
  const trials = trialsWith({ sqlite: 90, duckdb: 80, trajectdb: 20 })
  expect(decide(trials).search).toMatchObject({
    sqlite: { verdict: 'keep' },
    duckdb: { verdict: 'restrict' },
    trajectdb: { verdict: 'defer' }
  })
  const rules = { ...committed, evidence: { liveModelTraces: true } }
  expect(decide(trials, { rules }).search.trajectdb.verdict).toBe('adopt')
  expect(decide(trials, { rules }).diff.trajectdb.verdict).toBe('restrict')
})

it('defers a store over a budget, also one that no single workload has', () => {
  const slow = decide(trialsWith({ sqlite: 10, duckdb: 10, trajectdb: 101 }))
  expect(slow.search.trajectdb.verdict).toBe('defer')
  expect(slow.diff.trajectdb.verdict).toBe('restrict')
  const large = decide(
    trialsWith({ sqlite: 10, duckdb: 10, trajectdb: 10 }, ({ arm, memory }) =>
      arm === 'duckdb' ? { memory: { ...memory, search: 700 } } : {}
    )
  )
  expect(Object.values(large).map(({ duckdb }) => duckdb.verdict)).toEqual(
    Object.keys(committed.workloads).map(() => 'defer')
  )
})

it('tells the memory of a refused question from that of the workloads', () => {
  const trials = trialsWith({ sqlite: 10, duckdb: 10, trajectdb: 10 }, ({ arm, memory }) =>
    arm === 'trajectdb'
      ? { memory: { ...memory, declaredUnsupported: 700 }, reported: ['bashSuccessNext'] }
      : {}
  )
  const inputs = { rules: committed, trials, corpora, erasedBytes, exportedSpans: null }
  expect(decideWorkloads(inputs).diff.trajectdb).toMatchObject({
    verdict: 'defer',
    reasons: Array(2)
      .fill('(most in declaredUnsupported, 90 in diff)')
      .map((note) => expect.stringContaining(note))
  })
  const { diff, search } = decideWithoutDeclared(inputs)
  expect([diff, search].map(({ trajectdb }) => trajectdb.verdict)).toEqual(['restrict', 'restrict'])
})

it('is inconclusive when two identical arms differ too much or a round is missing', () => {
  const noisy = decide(trialsWith({ sqlite: 40, 'sqlite-control': 90, duckdb: 10, trajectdb: 10 }))
  expect(noisy.search.duckdb).toMatchObject({ verdict: 'defer', conclusive: false })
  expect(noisy.search.sqlite.verdict).toBe('keep')
  const failed = decide(
    trialsWith({ sqlite: 40, duckdb: 10, trajectdb: 10 }, ({ arm, round }) =>
      arm === 'duckdb' && round === 3 ? { failure: 'time_limit' } : {}
    )
  )
  expect(failed.search.duckdb).toMatchObject({ verdict: 'defer', conclusive: false })
  expect(failed.search.trajectdb.conclusive).toBe(true)
})

it('defers erasure alone where erased bytes stay, and what the export cannot answer', () => {
  const trials = trialsWith({ sqlite: 10, duckdb: 10, trajectdb: 10 })
  const left = { stages: { afterTheDocumentedReclaim: { files: ['audit.jsonl'] } } }
  const decision = decide(trials, {
    erasedBytes: { ...erasedBytes, trajectdb: left },
    exportedSpans: { unsupported: { workloads: { reconstruction: 'no events' }, questions: {} } }
  })
  expect(decision.erasure.trajectdb.verdict).toBe('defer')
  expect(decision.reconstruction.trajectdb.verdict).toBe('defer')
  expect(decision.reconstruction.duckdb.verdict).toBe('restrict')
  expect(decision.costs.trajectdb.verdict).toBe('restrict')
})

it('defers live writes when the export slows a turn, and a search that the store refuses', () => {
  const trials = trialsWith({ sqlite: 10, duckdb: 10, trajectdb: 10 }, ({ arm }) =>
    arm === 'trajectdb' ? { reported: ['bashSuccessNext'] } : {}
  )
  const observe = { arms: { exporting: { overBudget: true, addedMs: 60 } } }
  const decision = decide(trials, { observe })
  expect(decision.liveWrites.trajectdb.verdict).toBe('defer')
  expect(decision.search.trajectdb.verdict).toBe('defer')
  expect(decision.costs.trajectdb.verdict).toBe('restrict')
})

it('reports two stores that change places between corpora, but not within the noise', () => {
  const trials = trialsWith({
    sqlite: { synthetic: 10, observed: 60, observedAtLimit: 60 },
    duckdb: { synthetic: 50, observed: 20, observedAtLimit: 57 },
    trajectdb: 200
  })
  expect(rankingReversals({ rules: committed, trials })).toEqual([
    {
      workload: 'search',
      from: 'synthetic',
      to: 'observed',
      fasterBefore: 'sqlite',
      fasterAfter: 'duckdb'
    }
  ])
})

it('finds a slower turn over budget, and fails on an event that never arrived', () => {
  const rules = { ...committed.observe, rounds: 2 }
  const runs = (exporting) =>
    [0, 1].flatMap((round) =>
      rules.arms.map((arm) => ({
        arm,
        round,
        turnMs: [100, 100, 300],
        ...(arm === 'exporting' ? exporting : {})
      }))
    )
  expect(judgeObserve(runs({}), rules).failures).toEqual([])
  const slower = judgeObserve(runs({ turnMs: [100, 151, 300] }), rules)
  expect(slower.arms.exporting.overBudget).toBe(true)
  expect(slower.arms['local-only'].overBudget).toBe(false)
  expect(judgeObserve(runs({ exported: { refused: 0, unsent: 1 } }), rules).failures).toHaveLength(
    1
  )
  expect(judgeObserve(runs({}).slice(1), rules).failures).toHaveLength(1)
})
