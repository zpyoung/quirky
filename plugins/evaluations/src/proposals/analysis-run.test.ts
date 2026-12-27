import { afterEach, beforeEach, expect, it } from 'vitest'
import { readableRecords } from '../records/readable-records.fixture'
import { readSupport, type AnalysisSettings } from './analysis-record'
import { advanceAnalysis, startAnalysis, type AnalysisStart } from './analysis-run'
import { listFindings } from './proposal-agent-views'
import {
  AS_OF,
  failed,
  harmfulRuns,
  observation,
  repeated,
  signal,
  snapshotOf,
  STALE_COMPLETION,
  TASK_SUCCESS
} from './proposal-fixtures'
import type { RunObservation } from './run-observation'
import {
  accepted,
  analysisStart,
  codesOf,
  PROJECT,
  SETTINGS,
  StoredProposals
} from './stored-proposals.fixture'

const PATTERNS = [
  STALE_COMPLETION,
  { id: 'reread-file', version: 1 },
  { id: 'skipped-check', version: 1 }
]

let store: StoredProposals
beforeEach(() => {
  store = new StoredProposals()
})
afterEach(() => store.db.close())

const start = (
  changes: Partial<AnalysisStart> = {},
  runs: RunObservation[] = harmfulRuns(),
  now = AS_OF
) => startAnalysis(store.records, analysisStart(changes), snapshotOf(runs), now)

/** Each look at the clock takes one unit, and one step of the analysis takes two looks. */
function clockFor(steps: number) {
  let looks = 0
  return { now: () => (looks += 1), deadline: steps * 2 + 1 }
}
const ALL = { now: () => AS_OF, deadline: Infinity }

const databaseText = (): string =>
  ['evaluation_documents', 'evaluation_states']
    .map((table) => JSON.stringify(store.db.db.prepare(`SELECT * FROM ${table}`).all()))
    .join()

it('goes on after a crash with the runs and settings it started with', () => {
  const { key } = accepted(start({ patterns: PATTERNS }))
  expect(advanceAnalysis(store.records, key, clockFor(1))).toBe('waiting')
  expect(() => advanceAnalysis(store.dyingRecords(), key, ALL)).toThrow('worker_died')
  expect(listFindings(store.records, PROJECT, { analysisId: key.stateId }).items).toHaveLength(1)

  expect(advanceAnalysis(readableRecords(store.db), key, ALL)).toBe('finished')
  const resumed = listFindings(store.records, PROJECT, {})

  const other = new StoredProposals()
  const whole = accepted(
    startAnalysis(
      other.records,
      analysisStart({ patterns: PATTERNS }),
      snapshotOf(harmfulRuns()),
      AS_OF
    )
  )
  advanceAnalysis(other.records, whole.key, ALL)
  expect(resumed).toEqual(listFindings(other.records, PROJECT, {}))
  expect(resumed.items.map(({ pattern }) => pattern.id)).toEqual(PATTERNS.map(({ id }) => id))
  other.db.close()
})

it('starts the same analysis once, whoever asks and however often', () => {
  const first = accepted(start())
  expect(first.isNew).toBe(true)
  expect(accepted(start({ trigger: 'scheduled', schedule: { enabled: true } }))).toEqual({
    ...first,
    isNew: false
  })
  advanceAnalysis(store.records, first.key, ALL)
  // no money is asked for work that is done
  expect(accepted(start({ budget: null })).isNew).toBe(false)
  expect(store.records.openStates(PROJECT, 'analysis')).toEqual([])
})

it('refuses to start without consent, money, a closed window or its own runs', () => {
  const foreign = observation('foreign', {
    cohort: { projectKey: 'other', taskClass: 'concurrency', risk: 'high' }
  })
  expect(codesOf(start({ trigger: 'scheduled' }))).toEqual(['schedule_disabled'])
  expect(codesOf(start({ budget: null }))).toEqual(['usage_unknown'])
  expect(codesOf(start({ window: { from: 0, to: AS_OF + 1 } }, undefined, AS_OF + 2))).toEqual([
    'snapshot_before_window_end'
  ])
  expect(codesOf(start({}, [...harmfulRuns(), foreign]))).toEqual(['snapshot_of_other_project'])
  expect(store.records.openStates(PROJECT, 'analysis')).toEqual([])
})

it('stores nothing about a sealed run, so a changed holdout changes nothing', () => {
  const sealed = repeated(30, 'sealed-marker', () => {
    const { evidence } = observation('any')
    return { signals: [signal('present')], evidence: { ...evidence, partition: 'holdout' } }
  })
  const withSealed = accepted(start({}, [...harmfulRuns(), ...sealed]))
  advanceAnalysis(store.records, withSealed.key, ALL)
  expect(databaseText()).toContain('run-clean-1')
  expect(databaseText()).not.toContain('sealed-marker')
  expect(accepted(start())).toEqual({ ...withSealed, isNew: false })
})

it('compares two answers only for trace patterns', () => {
  const tracePattern = { id: 'trace-repeated-check-failure', version: 2 }
  const settings: AnalysisSettings = {
    ...SETTINGS,
    contrasts: [{ kind: 'presence' }, { kind: 'intervention', taken: 'retry', instead: 'research' }]
  }
  const started = accepted(start({ patterns: [STALE_COMPLETION, tracePattern], settings }))
  advanceAnalysis(store.records, started.key, ALL)
  const items = listFindings(store.records, PROJECT, { analysisId: started.key.stateId }).items
  const kindsOf = (patternId: string) =>
    new Set(
      items.filter(({ pattern }) => pattern.id === patternId).map(({ contrast }) => contrast.kind)
    )
  expect(kindsOf(STALE_COMPLETION.id)).toEqual(new Set(['presence']))
  expect(kindsOf(tracePattern.id)).toEqual(new Set(['presence', 'intervention']))
})

it('counts everything one job tried against its own findings', () => {
  const runs = [
    ...repeated(11, 'missed', (index) => ({
      signals: [signal('present')],
      ...(index < 8 ? { outcome: failed } : {})
    })),
    ...repeated(40, 'clean')
  ]
  const statusOf = (settings: AnalysisStart['settings'], patterns = [STALE_COMPLETION]) => {
    const { key } = accepted(start({ settings, patterns }, runs))
    advanceAnalysis(store.records, key, ALL)
    return listFindings(store.records, PROJECT, { analysisId: key.stateId }).items[0].status
  }
  const many = Array.from({ length: 60 }, (_, index) => ({ id: `other-${index}`, version: 1 }))
  const metrics = [TASK_SUCCESS, ...many.slice(0, 7).map(({ id }) => ({ ...TASK_SUCCESS, id }))]
  expect(statusOf(SETTINGS)).toBe('supported')
  expect(statusOf({ ...SETTINGS, metrics }, [STALE_COMPLETION, ...many])).toBe('observation')
})

it('analyses a closed window once on schedule, whatever is added after it or late', () => {
  const scheduled = (runs: RunObservation[]) =>
    start({ trigger: 'scheduled', schedule: { enabled: true } }, runs)
  const first = accepted(scheduled(harmfulRuns()))
  const later = repeated(3, 'later', () => ({ startedAt: 6_000, endedAt: 6_100 }))
  expect(accepted(scheduled([...harmfulRuns(), ...later]))).toEqual({ ...first, isNew: false })
  expect(databaseText()).not.toContain('run-later-1')

  const late = [...harmfulRuns(), observation('late')]
  expect(scheduled(late)).toMatchObject({
    ok: false,
    reasons: [{ code: 'window_already_analyzed', subject: first.key.stateId }]
  })
  // a person may still ask for it
  expect(accepted(start({}, late)).isNew).toBe(true)
})

it('stores the runs behind a group once, however many metrics judge it', () => {
  const metrics = ['one', 'two', 'three'].map((id) => ({ ...TASK_SUCCESS, id }))
  const { key } = accepted(start({ settings: { ...SETTINGS, metrics } }))
  advanceAnalysis(store.records, key, ALL)
  const { items } = listFindings(store.records, PROJECT, {})
  expect(items).toHaveLength(3)
  const holding = store.db.db
    .prepare(
      `SELECT kind FROM evaluation_documents
       WHERE kind <> 'analysis-snapshot' AND document_json LIKE '%harnessRevision%'`
    )
    .all()
  expect(holding).toHaveLength(1)
  for (const { id } of items) {
    expect(readSupport(store.records, PROJECT, id)?.runBases).toHaveLength(52)
  }
})
