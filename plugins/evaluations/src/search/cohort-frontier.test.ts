import { expect, it } from 'vitest'
import { buildCohortFrontier, intendedCandidate, invalidateFrontier } from './cohort-frontier'
import {
  frontierDigest,
  frontierEntriesFrom,
  groupByConditions,
  type FrontierEntry,
  type FrontierRecord,
  type FrontierRules
} from './frontier-records'
import { digest } from './search-scenario.fixture'

const revision = (id: string, character: string) => ({ id, revision: 1, digest: digest(character) })
const metric = { tolerance: 0, limit: null, range: null }
const rules: FrontierRules = {
  version: 1,
  id: 'frontier-1',
  basis: {
    cohort: { projectKey: 'folder:/work/project', taskClass: 'concurrency', risk: 'high' },
    dataset: revision('dataset', '2'),
    partition: 'validation',
    scoring: revision('scoring', '3'),
    environment: digest('4'),
    providers: digest('5'),
    resourceLimits: digest('6')
  },
  nature: 'measured',
  metrics: [
    {
      ...metric,
      id: 'recall',
      unit: 'share',
      direction: 'maximize',
      category: 'quality',
      range: { min: 0, max: 1 }
    },
    { ...metric, id: 'cost', unit: 'usd-micros', direction: 'minimize', category: 'cost' },
    { ...metric, id: 'time', unit: 'ms', direction: 'minimize', category: 'latency' }
  ],
  constraints: ['permissions'],
  minimumUnits: 30,
  uncertainty: 'supported-only',
  fixedAt: 5
}
const [A, B, C, D, BASELINE] = ['a', 'b', 'c', 'd', 'e'].map(digest)
const NAMES = new Map([
  [A, 'A'],
  [B, 'B'],
  [C, 'C'],
  [D, 'D'],
  [BASELINE, 'baseline']
])

type Status = 'passed' | 'failed' | 'unknown'
const entry = (
  id: string,
  [recall, dollars, minutes]: [number, number | null, number],
  changes: Partial<FrontierEntry> = {},
  { status = 'passed', samples = 40 }: { status?: Status; samples?: number } = {}
): FrontierEntry => {
  const evidenceId = changes.evidenceId ?? `report-${id[0]}`
  const measurement = (value: number | null, unit: string) => ({
    value,
    unit,
    uncertainty: value === null ? null : { low: value, high: value },
    samples,
    reason: null,
    evidence: [{ id: evidenceId, digest: null }]
  })
  return {
    evidenceId,
    evidenceDigest: digest('8'),
    basis: rules.basis,
    nature: 'measured',
    outcome: 'eligible',
    startedAt: 6,
    decidedAt: 10,
    result: {
      configurationDigest: id,
      constraints: [{ id: 'permissions', status, reason: null }],
      measurements: {
        recall: measurement(recall, 'share'),
        cost: measurement(dollars === null ? null : dollars * 1_000_000, 'usd-micros'),
        time: measurement(minutes * 60_000, 'ms')
      }
    },
    parentDigest: id === BASELINE ? null : BASELINE,
    withdrawn: null,
    ...changes
  }
}
const baseline = entry(BASELINE, [0.85, 5, 15])
const specExample = [
  entry(A, [0.98, 4.5, 12]),
  entry(B, [0.95, 1.2, 5]),
  entry(C, [0.88, 0.3, 1]),
  entry(D, [0.92, 2, 8]),
  baseline
]

const build = (entries: FrontierEntry[], changes: Partial<FrontierRules> = {}): FrontierRecord => {
  const built = buildCohortFrontier({
    rules: { ...rules, ...changes },
    entries,
    baselineDigest: BASELINE,
    builtAt: 20
  })
  if (!built.ok) {
    throw new Error(built.reasons.map(({ code }) => code).join())
  }
  return built.frontier
}
const standings = ({ rows }: FrontierRecord) =>
  Object.fromEntries(
    rows.map(({ configurationDigest, standing }) => [NAMES.get(configurationDigest), standing])
  )
const rowOf = (record: FrontierRecord, id: string) =>
  record.rows.find(({ configurationDigest }) => configurationDigest === id)
const reasonsOf = (record: FrontierRecord, id: string) =>
  rowOf(record, id)?.reasons.map(({ code, subject }) => (subject ? `${code}:${subject}` : code))

const withFloor = (limit: number) => ({
  metrics: rules.metrics.map((row) => (row.id === 'recall' ? { ...row, limit } : row))
})
const intend = (record: FrontierRecord, chosenId: string | null = B) => {
  const result = intendedCandidate(
    record,
    { mode: 'ask', order: [], chosenId, incumbentId: null },
    30
  )
  return result.ok
    ? NAMES.get(result.intended.configurationDigest)
    : result.reasons.map(({ code }) => code)
}

it('keeps A, B and C, and explains why D is out', () => {
  const record = build(specExample)
  expect(standings(record)).toEqual({
    A: 'frontier',
    B: 'frontier',
    C: 'frontier',
    D: 'dominated',
    baseline: 'dominated'
  })
  expect(rowOf(record, D)).toMatchObject({
    dominatedBy: [{ id: B, better: ['recall', 'cost', 'time'] }],
    reasons: [{ code: 'dominated_by', subject: B, evidenceIds: ['report-d'] }],
    evidenceId: 'report-d'
  })
  expect(record.advisories).toMatchObject([{ code: 'category_not_compared', subject: 'effort' }])
})

it('excludes C with a 90% recall floor', () => {
  const record = build(specExample, withFloor(0.9))
  expect(standings(record)).toMatchObject({ A: 'frontier', B: 'frontier', C: 'infeasible' })
  expect(reasonsOf(record, C)).toEqual(['limit_failed:recall'])
})

it('keeps a tie, and both sides of a difference that nothing supports', () => {
  const tied = build([entry(A, [0.95, 1.2, 5]), entry(B, [0.95, 1.2, 5]), baseline])
  expect(standings(tied)).toMatchObject({ A: 'frontier', B: 'frontier' })
  expect(rowOf(tied, A)?.tiedWith).toEqual([B])
  const unsure = entry(D, [0.92, 2, 8])
  for (const measurement of Object.values(unsure.result.measurements)) {
    measurement.uncertainty = { low: null, high: null }
  }
  const record = build([entry(B, [0.95, 1.2, 5]), unsure, baseline])
  expect(standings(record)).toMatchObject({ B: 'frontier', D: 'frontier' })
  expect(rowOf(record, D)?.uncertainAgainst).toContain(B)
})

it.each<[string, FrontierEntry, string, string[]]>([
  ['an unknown spend', entry(C, [0.99, null, 1]), 'inconclusive', ['metric_unknown:cost']],
  [
    'another cohort',
    entry(C, [0.99, 0.1, 1], {
      basis: { ...rules.basis, cohort: { ...rules.basis.cohort, risk: 'low' } }
    }),
    'not-comparable',
    ['basis_mismatch:cohort']
  ],
  [
    'another partition',
    entry(C, [0.99, 0.1, 1], { basis: { ...rules.basis, partition: 'development' } }),
    'not-comparable',
    ['basis_mismatch:partition']
  ],
  [
    'a simulation',
    entry(C, [0.99, 0.1, 1], { nature: 'simulated' }),
    'not-comparable',
    ['basis_mismatch:nature']
  ],
  [
    'a cheap candidate that breaks a rule',
    entry(C, [0.99, 0.1, 1], {}, { status: 'failed' }),
    'infeasible',
    ['constraint_failed:permissions']
  ],
  [
    'too few units',
    entry(C, [0.99, 0.1, 1], {}, { samples: 29 }),
    'inconclusive',
    ['insufficient_evidence']
  ],
  [
    'an inconclusive evaluation',
    entry(C, [0.99, 0.1, 1], { outcome: 'inconclusive' }),
    'inconclusive',
    ['evaluation_inconclusive']
  ],
  [
    'a rejected evaluation',
    entry(C, [0.99, 0.1, 1], { outcome: 'rejected' }),
    'infeasible',
    ['evaluation_rejected']
  ]
])('lets %s beat nothing and says why', (_name, candidate, standing, reasons) => {
  const record = build([entry(B, [0.95, 1.2, 5]), candidate, baseline])
  expect(standings(record)).toMatchObject({ B: 'frontier', C: standing })
  expect(reasonsOf(record, C)).toEqual(reasons)
  expect(intend(record, C)).not.toBe('C')
})

it('never picks the better of two results that disagree', () => {
  const older = { evidenceId: 'older', decidedAt: 9 }
  const failed = entry(B, [0.95, 1.2, 5], older, { status: 'failed' })
  const disputed = build([failed, entry(B, [0.95, 1.2, 5]), baseline])
  expect(reasonsOf(disputed, B)).toEqual(['conflicting_results'])
  expect(rowOf(disputed, B)?.reasons[0].evidenceIds).toEqual(['report-b', 'older'])
  const rejected = entry(B, [0.95, 1.2, 5], { ...older, outcome: 'rejected' })
  expect(reasonsOf(build([rejected, entry(B, [0.95, 1.2, 5]), baseline]), B)).toEqual([
    'conflicting_results'
  ])
  const belowFloor = entry(B, [0.7, 1.2, 5], older)
  const retried = build([belowFloor, entry(B, [0.95, 1.2, 5]), baseline], withFloor(0.8))
  expect(reasonsOf(retried, B)).toEqual(['conflicting_results'])
  const repeated = build([entry(B, [0.99, 0.1, 1], older), entry(B, [0.95, 1.2, 5]), baseline])
  expect(rowOf(repeated, B)).toMatchObject({
    standing: 'frontier',
    evidenceId: 'report-b',
    olderEvidenceIds: ['older'],
    measurements: { recall: { value: 0.95 } }
  })
})

it('always shows the baseline, measured or not', () => {
  const [row] = build([entry(B, [0.95, 1.2, 5])]).rows
  expect(row).toMatchObject({ isBaseline: true, standing: 'inconclusive', evidenceId: null })
})

it.each([
  ['provider-drift', digest('5'), 'withdrawn:provider_drift'],
  ['dataset-withdrawn', digest('2'), 'withdrawn:dataset_withdrawn'],
  ['candidate-withdrawn', B, 'withdrawn:candidate_withdrawn']
] as const)('replaces the frontier on %s and keeps the old record', (kind, subject, reason) => {
  const record = build(specExample)
  const before = frontierDigest(record)
  const event = { kind, subject, at: 25 }
  const next = invalidateFrontier(record, event)
  expect(reasonsOf(next, B)).toEqual([reason])
  expect(next.previousDigest).toBe(before)
  expect(frontierDigest(record)).toBe(before)
  expect(invalidateFrontier(next, event)).toBe(next)
  expect(intend(record)).toBe('B')
  expect(intend(next)).toContain('choice_no_longer_valid')
})

it('brings a candidate back into contention when what beat it is withdrawn', () => {
  const next = invalidateFrontier(build(specExample), {
    kind: 'candidate-withdrawn',
    subject: B,
    at: 25
  })
  expect(standings(next)).toMatchObject({ B: 'withdrawn', D: 'frontier' })
})

it('names an intended candidate only from complete, measured validation results', () => {
  expect(intend(build(specExample), null)).toEqual([
    'choice_not_authorized',
    ...Array(3).fill('candidate_open')
  ])
  expect(intend(build(specExample), BASELINE)).toEqual(['baseline_kept'])
  const holdout = { ...rules.basis, partition: 'holdout' as const }
  const sealed = specExample.map((row) => ({ ...row, basis: holdout }))
  expect(intend(build(sealed, { basis: holdout }))).toEqual(['partition_cannot_choose'])
  const simulated = specExample.map((row) => ({ ...row, nature: 'simulated' as const }))
  expect(intend(build(simulated, { nature: 'simulated' }))).toEqual(['evidence_simulated'])
  expect(intend(build(specExample, { fixedAt: 7 }))).toEqual(['rules_fixed_after_results'])
  const [, ...others] = rules.metrics
  expect(intend(build(specExample, { metrics: others }))).toEqual(['quality_not_compared'])
  expect(intend(build([entry(B, [0.95, 1.2, 5])]))).toEqual([
    'baseline_not_settled',
    'baseline_not_measured'
  ])
})

it('says how many candidates it could not compare and then names none', () => {
  const many = Array.from({ length: 201 }, (_, index) =>
    entry(index.toString(16).padStart(64, '0'), [0.9, 1, 1], { evidenceId: `report-${index}` })
  )
  const record = build([...many, baseline])
  expect(record).toMatchObject({ isPartial: true, omittedCandidates: 2 })
  expect(record.rows.some(({ isBaseline }) => isBaseline)).toBe(true)
  expect(intend(record, many[0].result.configurationDigest)).toEqual(['frontier_partial'])
})

it('is the same record whatever order the results arrive in', () => {
  expect(frontierDigest(build(specExample.toReversed()))).toBe(frontierDigest(build(specExample)))
})

const verdict = {
  version: 1 as const,
  id: 'verdict-1',
  experimentId: 'experiment-1',
  planDigest: digest('1'),
  shortlistDigest: null,
  basis: rules.basis,
  nature: 'measured' as const,
  outcome: 'eligible' as const,
  candidate: specExample[1].result,
  baseline: baseline.result,
  effects: {},
  coverage: { units: 40, plannedPairs: 40, completePairs: 40, omittedPairs: 0 },
  reasons: [],
  evidenceIds: [],
  evaluator: { kind: 'plugin' as const, id: 'evaluator' },
  startedAt: 6,
  decidedAt: 10
}

it('keeps the baseline settled when only its comparison with one candidate was not', () => {
  const unclear = {
    ...verdict,
    id: 'verdict-2',
    outcome: 'inconclusive' as const,
    candidate: specExample[0].result,
    decidedAt: 11
  }
  const record = build([
    ...frontierEntriesFrom({ ...verdict, candidate: entry(C, [0.8, 6, 16]).result }, null),
    ...frontierEntriesFrom(unclear, null)
  ])
  expect(standings(record)).toEqual({ A: 'inconclusive', C: 'dominated', baseline: 'frontier' })
  expect(intend(record, null)).not.toBe('C')
})

it('groups verdicts by their conditions and leaves unrecorded ones out', () => {
  const unrecorded = { ...verdict, basis: { ...rules.basis, providers: null } }
  const { groups, ungrouped } = groupByConditions([
    ...frontierEntriesFrom(verdict, null),
    ...frontierEntriesFrom(unrecorded, null)
  ])
  expect(groups.map(({ entries }) => entries.length)).toEqual([2])
  expect(ungrouped).toHaveLength(2)
  expect(standings(build(groups[0].entries))).toEqual({ B: 'frontier', baseline: 'dominated' })
})
