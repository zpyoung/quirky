import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { decideTrial } from './trial-decision.mjs'

const rules = JSON.parse(readFileSync(new URL('./decision-rules.json', import.meta.url), 'utf8'))
const CORPUS_BYTES = 1_000_000
const checked = (failed = []) => ({
  gates: Object.fromEntries(
    Object.keys(rules.gates).map((gate) => [gate, { passed: !failed.includes(gate), problems: [] }])
  )
})

/** Every round of an arm, with the same latency for every query unless `matchMs` varies it. */
function roundsOf(arm, matchMs, changes = {}) {
  return Array.from({ length: rules.schedule.rounds }, (_, round) => ({
    arm,
    round,
    failure: null,
    leftover: false,
    problems: [],
    droppedEvents: 0,
    samples: {
      match: [typeof matchMs === 'function' ? matchMs(round) : matchMs],
      accept: [5],
      historyPage: [5]
    },
    prepareMs: 5,
    reopenMs: 5,
    eraseScopeMs: 5,
    peakTreeRssMiB: 100,
    acceptCpuSeconds: 1,
    matchCpuSeconds: 1,
    diskBytes: CORPUS_BYTES,
    ...changes
  }))
}

function decide({ control = 80, sqlite = 80, duckdb = [], conformance = {} }) {
  return decideTrial({
    rules,
    corpusBytes: CORPUS_BYTES,
    conformance: {
      sqlite: checked(),
      duckdb: checked(),
      trajectdb: { available: false, reason: 'not_installed' },
      ...conformance
    },
    trials: [...roundsOf('sqlite', sqlite), ...roundsOf('sqlite-control', control), ...duckdb]
  })
}

it('replaces the simpler adapter only for a large enough gain', () => {
  const replaced = decide({ duckdb: roundsOf('duckdb', 30) })
  expect(replaced).toMatchObject({ outcome: 'replaced', adapter: 'duckdb' })
  expect(replaced.candidates.trajectdb).toEqual({ status: 'unavailable', reason: 'not_installed' })

  expect(decide({ duckdb: roundsOf('duckdb', 41) })).toMatchObject({
    outcome: 'simplest',
    adapter: 'sqlite'
  })
  expect(decide({ sqlite: 20, control: 20, duckdb: roundsOf('duckdb', 5) })).toMatchObject({
    outcome: 'simplest',
    adapter: 'sqlite'
  })
  expect(decide({ duckdb: roundsOf('duckdb', (round) => (round === 0 ? 80 : 20)) })).toMatchObject({
    outcome: 'simplest',
    adapter: 'sqlite'
  })
})

it('rejects a faster candidate for one failed gate, or one bad measured round', () => {
  const fast = roundsOf('duckdb', 10)
  expect(decide({ duckdb: fast, conformance: { duckdb: checked(['matches']) } })).toMatchObject({
    adapter: 'sqlite',
    candidates: { duckdb: { status: 'rejected', failedGates: ['matches'] } }
  })
  for (const [change, gate] of [
    [{ problems: ['match exactCall'] }, 'match (measured round)'],
    [{ droppedEvents: 1 }, 'acknowledged (measured round)'],
    [{ leftover: true }, 'teardown (measured round)']
  ]) {
    const [first, ...others] = fast
    expect(decide({ duckdb: [{ ...first, ...change }, ...others] })).toMatchObject({
      adapter: 'sqlite',
      candidates: { duckdb: { status: 'rejected', failedGates: [gate] } }
    })
  }
})

it('keeps the simpler adapter when the run is inconclusive', () => {
  const fast = roundsOf('duckdb', 10)
  for (const input of [
    { duckdb: fast, control: 160 },
    { duckdb: fast.slice(1) },
    { duckdb: fast.map((trial) => ({ ...trial, failure: 'time_limit' })) }
  ]) {
    expect(decide(input)).toMatchObject({ outcome: 'inconclusive', adapter: 'sqlite' })
  }
})

it('passes over a candidate that exceeds a budget, and names none when all do', () => {
  const large = { peakTreeRssMiB: rules.budgets.peakTreeRssMiB + 1 }
  expect(decide({ sqlite: 150, control: 150, duckdb: roundsOf('duckdb', 90) })).toMatchObject({
    adapter: 'duckdb',
    candidates: { sqlite: { overBudget: ['matchP95Ms'] } }
  })
  expect(
    decide({ sqlite: 150, control: 150, duckdb: roundsOf('duckdb', 90, large) })
  ).toMatchObject({ outcome: 'none', adapter: null })
})
