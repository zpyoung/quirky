import { describe, expect, it } from 'vitest'
import {
  COMPARISON_CANDIDATE_LIMIT,
  compareCandidates,
  comparisonBasisKey,
  selectCandidate,
  type ComparisonCandidate,
  type ObjectiveComparison,
  type ObjectiveMeasurement
} from '../packages/plugin-sdk/objective-comparison'
import {
  CANDIDATE_SELECTION_FIXTURES,
  OBJECTIVE_COMPARISON_FIXTURES
} from '../packages/plugin-sdk/objective-comparison-fixtures'

const ASK = { mode: 'ask' as const, order: [], chosenId: null, incumbentId: null }

function standingsOf(comparison: unknown, candidates: unknown) {
  return Object.fromEntries(
    compareCandidates(comparison, candidates).rows.map(({ id, standing }) => [id, standing])
  )
}

function comparisonOf(metricIds: string[], tolerance: number): ObjectiveComparison {
  return {
    version: 1,
    id: 'trade-offs',
    revision: '1',
    basis: { dataset: 'd1' },
    constraints: ['tests'],
    metrics: metricIds.map((id) => ({
      id,
      unit: 'points',
      direction: 'maximize',
      tolerance,
      limit: null
    })),
    uncertainty: 'supported-only'
  }
}

function candidateOf(
  id: string,
  values: Record<string, readonly [value: number, spread: number]>,
  overrides: Partial<ComparisonCandidate> = {}
): ComparisonCandidate {
  const measured = ([value, spread]: readonly [number, number]): ObjectiveMeasurement => ({
    value,
    unit: 'points',
    uncertainty: spread === 0 ? null : { low: value - spread, high: value + spread },
    samples: null,
    reason: null,
    evidence: []
  })
  return {
    version: 1,
    id,
    parentId: null,
    withdrawn: null,
    basis: { dataset: 'd1' },
    constraints: [{ id: 'tests', status: 'passed', reason: null }],
    metrics: Object.fromEntries(
      Object.entries(values).map(([metric, value]) => [metric, measured(value)])
    ),
    ...overrides
  }
}

describe('compareCandidates', () => {
  it.each(OBJECTIVE_COMPARISON_FIXTURES)(
    '$name',
    ({ comparison, candidates, standings, reasons }) => {
      const { rows } = compareCandidates(comparison, candidates)

      expect(Object.fromEntries(rows.map(({ id, standing }) => [id, standing]))).toEqual(standings)
      expect(
        Object.fromEntries(
          rows.flatMap((row) => (row.reasons.length > 0 ? [[row.id, row.reasons]] : []))
        )
      ).toEqual(reasons)
      expect(standingsOf(comparison, candidates.toReversed())).toEqual(standings)
    }
  )

  it('explains what beat a candidate, what tied it and what the noise left open', () => {
    const report = compareCandidates(comparisonOf(['quality', 'speed'], 0), [
      candidateOf('best', { quality: [9, 0], speed: [5, 0] }),
      candidateOf('twin', { quality: [9, 0], speed: [5, 0] }),
      candidateOf('noisy', { quality: [9, 2], speed: [5, 0] }),
      candidateOf('slower', { quality: [9, 0], speed: [4, 0] })
    ])

    expect(report.rows).toMatchObject([
      { tiedWith: ['twin'], uncertainAgainst: ['noisy'], dominatedBy: [] },
      { tiedWith: ['best'], uncertainAgainst: ['noisy'], dominatedBy: [] },
      { tiedWith: [], uncertainAgainst: ['best', 'twin', 'slower'], dominatedBy: [] },
      {
        selectable: true,
        dominatedBy: [
          { id: 'best', better: ['speed'] },
          { id: 'twin', better: ['speed'] }
        ]
      }
    ])
  })

  it('does not call a candidate it beat an open question', () => {
    const comparison = comparisonOf(['quality', 'speed'], 1)
    const { rows } = compareCandidates(comparison, [
      candidateOf('winner', { quality: [11, 1], speed: [9, 0] }),
      candidateOf('beaten', { quality: [10, 0], speed: [5, 0] })
    ])

    expect(rows).toMatchObject([
      { standing: 'frontier', uncertainAgainst: [] },
      { standing: 'dominated', uncertainAgainst: [] }
    ])
  })

  it('never empties the frontier and never depends on input order', () => {
    let seed = 7
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647
    const metricCountsWithCircles = new Set<number>()
    for (let round = 0; round < 1500; round++) {
      const metricIds = ['quality', 'speed', 'thrift'].slice(0, 1 + (round % 3))
      const comparison = comparisonOf(metricIds, 1)
      const candidates = Array.from({ length: 3 + Math.floor(random() * 5) }, (_, index) =>
        candidateOf(
          `c${index}`,
          Object.fromEntries(
            metricIds.map((id, position) => {
              // the first three rotate steps just under the tolerance, which can dominate in a circle
              const step = index < 3 ? (index + position) % 3 : Math.floor(random() * 3)
              return [id, [step * 0.9, random() < 0.1 ? random() : 0]]
            })
          )
        )
      )
      const { rows } = compareCandidates(comparison, candidates)

      expect(rows.some(({ standing }) => standing === 'frontier')).toBe(true)
      expect(standingsOf(comparison, candidates.toReversed())).toEqual(
        standingsOf(comparison, candidates)
      )
      if (rows.some(({ reasons }) => reasons.some(({ code }) => code === 'tolerance_cycle'))) {
        metricCountsWithCircles.add(metricIds.length)
      }
    }

    expect([...metricCountsWithCircles]).toEqual([3])
  })

  it('reports unreadable rules and candidates without throwing', () => {
    const comparison = comparisonOf(['quality'], 0)
    const good = candidateOf('good', { quality: [1, 0] })

    for (const value of [null, 1, 'x', [], {}, { ...comparison, extra: true }]) {
      expect(compareCandidates(value, [good])).toMatchObject({
        status: 'unreadable',
        reason: 'malformed_comparison'
      })
    }
    expect(compareCandidates({ ...comparison, version: 2 }, [good])).toMatchObject({
      reason: 'unsupported_version'
    })
    expect(
      compareCandidates(
        comparison,
        Array.from({ length: COMPARISON_CANDIDATE_LIMIT + 1 }, () => good)
      )
    ).toMatchObject({ status: 'unreadable', reason: 'malformed_candidates' })
    expect(
      compareCandidates(comparison, [null, {}, good, good]).rows.map(({ reasons }) => reasons)
    ).toEqual([
      [{ code: 'malformed_candidate', subject: null }],
      [{ code: 'malformed_candidate', subject: null }],
      [{ code: 'duplicate_id', subject: null }],
      [{ code: 'duplicate_id', subject: null }]
    ])
  })

  it('reads a metric or basis named like an object built-in as missing', () => {
    const comparison = comparisonOf(['constructor'], 0)
    const row = compareCandidates(comparison, [candidateOf('bare', {})]).rows[0]
    const other = compareCandidates({ ...comparison, basis: { constructor: 'x' } }, [
      candidateOf('bare', {}, { basis: {} })
    ]).rows[0]

    expect(row).toMatchObject({
      standing: 'inconclusive',
      reasons: [{ code: 'metric_unknown', subject: 'constructor' }]
    })
    expect(other).toMatchObject({
      standing: 'not-comparable',
      reasons: [{ code: 'basis_unknown', subject: 'constructor' }]
    })
  })
})

describe('selectCandidate', () => {
  it.each(CANDIDATE_SELECTION_FIXTURES)('$name', ({ comparison, candidates, policy, expected }) => {
    expect(selectCandidate(comparison, candidates, policy)).toEqual(expected)
  })

  it('skips an unreadable candidate and refuses unreadable rules', () => {
    const comparison = comparisonOf(['quality'], 0)
    const good = candidateOf('good', { quality: [1, 0] })

    expect(selectCandidate(comparison, [null, good], ASK)).toMatchObject({ id: 'good' })
    expect(selectCandidate(null, [good], ASK)).toEqual({
      kind: 'none',
      reason: 'malformed_comparison'
    })
    expect(selectCandidate(comparison, [good], { ...ASK, order: [''] })).toEqual({
      kind: 'none',
      reason: 'malformed_policy'
    })
  })
})

describe('comparisonBasisKey', () => {
  it('groups by content and gives an unrecorded basis no cohort', () => {
    const key = comparisonBasisKey({ dataset: 'd1', partition: 'final' })

    expect(comparisonBasisKey({ partition: 'final', dataset: 'd1' })).toBe(key)
    expect(comparisonBasisKey({ dataset: 'd1', partition: 'development' })).not.toBe(key)
    expect(comparisonBasisKey({ dataset: 'd1', partition: null })).toBeNull()
  })
})
