import { describe, expect, it } from 'vitest'
import type { ComparisonReason } from '../../packages/plugin-sdk/objective-comparison'
import { OBJECTIVE_COMPARISON_FIXTURES } from '../../packages/plugin-sdk/objective-comparison-fixtures'
import {
  raceMetrics,
  reviseObjective,
  type AdaptiveLoopConfig,
  type HardConstraint,
  type ImproveObjective,
  type TradeoffMetric
} from './adaptive-objective'
import type { CheckpointMeasures } from './loop-checkpoint'
import {
  checkpointCandidate,
  compareLoopResults,
  compareResults,
  resultRules,
  type ResultCheckpoint
} from './loop-result-comparison'
import { resultReasonText } from './loop-result-text'

type Readings = readonly number[] | string | null

const time: TradeoffMetric = {
  id: 'time',
  label: 'Duration',
  command: 'time',
  timeoutSeconds: 60,
  unit: 's',
  direction: 'decrease',
  minimumChange: 2
}
const cost: TradeoffMetric = { ...time, id: 'cost', label: 'Cost', unit: '$', minimumChange: 1 }
const floor: TradeoffMetric = {
  ...time,
  id: 'recall',
  unit: '%',
  direction: 'increase',
  minimumChange: 1
}
const lint: HardConstraint = {
  id: 'lint',
  label: 'Lint',
  probe: { kind: 'command', command: 'lint', timeoutSeconds: 60 }
}

function goal(
  change: Partial<ImproveObjective> = {},
  constraints?: HardConstraint[]
): AdaptiveLoopConfig {
  return {
    version: 1,
    evidenceScope: 'loop',
    objective: {
      kind: 'improve',
      metric: { command: 'score', timeoutSeconds: 60, unit: 'points' },
      direction: 'increase',
      minimumChange: 1,
      tradeoffs: { metrics: [time] },
      ...change
    },
    ...(constraints ? { constraints } : {})
  }
}

/** `null` was never tried, and text is why a try found no number. */
function row(
  seq: number,
  readings: Record<string, Readings>,
  change: Partial<Omit<ResultCheckpoint, 'measures'>> & {
    measures?: Partial<CheckpointMeasures> | null
  } = {}
): ResultCheckpoint {
  const units: Record<string, string> = { metric: 'points', time: 's', cost: '$', recall: '%' }
  const { measures, ...rest } = change
  return {
    seq,
    parentSeq: seq === 1 ? null : seq - 1,
    objectiveRevision: 1,
    contents: `files-${seq}`,
    unmet: [],
    withdrawnReason: null,
    files: 'kept',
    ...rest,
    measures:
      measures === null
        ? null
        : {
            version: 1,
            environment: 'mac',
            doubts: [],
            metrics: Object.fromEntries(
              Object.entries(readings).flatMap(([id, taken]) =>
                taken === null
                  ? []
                  : [
                      [
                        id,
                        {
                          unit: units[id] ?? id,
                          readings: typeof taken === 'string' ? [] : [...taken],
                          reason: typeof taken === 'string' ? taken : null,
                          evidence: []
                        }
                      ]
                    ]
              )
            ),
            sameFilesAs: null,
            spendingIsKnown: true,
            ...measures
          }
  }
}

const twice = (value: number) => [value, value]
const point = (seq: number, quality: number, seconds: number, change?: Parameters<typeof row>[2]) =>
  row(seq, { metric: twice(quality), time: twice(seconds) }, change)
const FOUR = [point(1, 90, 30), point(2, 80, 15), point(3, 70, 5), point(4, 75, 40)]

function compare(
  rows: readonly ResultCheckpoint[],
  options: {
    adaptive?: AdaptiveLoopConfig
    /** What the rows were measured under, when the goal was changed since. */
    before?: AdaptiveLoopConfig
    choice?: number
    best?: number
  } = {}
) {
  const adaptive = options.adaptive ?? goal()
  const first = reviseObjective(null, options.before ?? adaptive, 0)
  const compared = compareLoopResults({
    adaptive,
    objective: options.before
      ? reviseObjective({ adaptive: options.before, objective: first }, adaptive, 1)
      : first,
    rows,
    choice: options.choice === undefined ? null : { checkpoint: options.choice, at: 5 },
    best: options.best ?? null
  })
  if (!compared) {
    throw new Error('nothing was compared')
  }
  const of = (seq: number) => {
    const result = compared.results.find(({ checkpoint }) => checkpoint === seq)
    if (!result) {
      throw new Error(`checkpoint ${seq} is not among the results`)
    }
    return result
  }
  return { ...compared, of }
}

const standings = ({ results }: Pick<ReturnType<typeof compare>, 'results'>) =>
  results.map(({ standing }) => standing)

describe('comparing the results of a loop', () => {
  it('gives the shared fixture its standings, and asks between the results that are left', () => {
    const fixture = OBJECTIVE_COMPARISON_FIXTURES.find(
      ({ name }) => name === 'three checkpoints trade quality for time and a fourth loses on both'
    )
    const compared = compare(FOUR)
    expect(standings(compared)).toEqual(Object.values(fixture?.standings ?? {}))
    expect(compared.of(4)).toMatchObject({
      reasons: [
        { code: 'dominated_by', subject: 'checkpoint:1' },
        { code: 'dominated_by', subject: 'checkpoint:2' }
      ],
      dominatedBy: [
        { checkpoint: 1, better: ['metric', 'time'] },
        { checkpoint: 2, better: ['metric', 'time'] }
      ]
    })
    expect(compared).toMatchObject({
      baseline: 1,
      current: 4,
      selection: { kind: 'ask', reason: 'choice_not_authorized', options: [1, 2, 3] }
    })
  })

  it.each([
    [['time'], 3],
    [['metric'], 1]
  ])('lets the order %j pick checkpoint %i', (order, checkpoint) => {
    const adaptive = goal({ tradeoffs: { metrics: [time], order } })
    expect(compare(FOUR, { adaptive }).selection).toEqual({
      kind: 'selected',
      checkpoint,
      reason: 'configured_order'
    })
  })

  it('counts a change of exactly the smallest one, whatever the unit and direction', () => {
    const adaptive = goal({ tradeoffs: { metrics: [floor, time] } })
    const measured = (seq: number, recall: number, seconds: number) =>
      row(seq, { metric: twice(80), recall: twice(recall), time: twice(seconds) })
    expect(standings(compare([measured(1, 90, 10), measured(2, 91, 10)], { adaptive }))).toEqual([
      'dominated',
      'frontier'
    ])
    expect(standings(compare([measured(1, 90, 10), measured(2, 90, 12)], { adaptive }))).toEqual([
      'frontier',
      'dominated'
    ])
    const tied = compare([measured(1, 90, 10), measured(2, 90.9, 11.9)], { adaptive, best: 2 })
    expect(tied.of(1).tiedWith).toEqual([2])
    expect(tied.selection).toEqual({ kind: 'selected', checkpoint: 2, reason: 'equivalent' })
  })

  it('counts the smallest change of a large number too, so giving up time for it is a question', () => {
    const bytes = goal({ direction: 'decrease' })
    const compared = compare([point(1, 1_000_000, 5), point(2, 999_999, 30)], { adaptive: bytes })
    expect(standings(compared)).toEqual(['frontier', 'frontier'])
    expect(compared.selection).toMatchObject({ kind: 'ask', options: [1, 2] })
  })
})

describe('what was not measured', () => {
  const priced = goal({ tradeoffs: { metrics: [time, cost] } })
  const [first, second, third, fourth] = [
    { metric: twice(90), time: twice(30), cost: twice(4) },
    { metric: twice(80), time: twice(15), cost: 'no price' },
    { metric: twice(70), time: twice(5), cost: twice(6) },
    { metric: twice(75), time: twice(40), cost: twice(9) }
  ]
  const rows = [row(1, first), row(2, second), row(3, third), row(4, fourth)]

  it('keeps a result with an unknown cost open, and never reads the cost as zero', () => {
    const compared = compare(rows, { adaptive: priced })
    expect(compared.of(2)).toMatchObject({
      standing: 'inconclusive',
      selectable: true,
      reasons: [{ code: 'metric_unknown', subject: 'cost' }],
      measures: { cost: { value: null, low: null, high: null, readings: 0, reason: 'no price' } }
    })
    expect(compared.of(4).dominatedBy).toEqual([
      { checkpoint: 1, better: ['metric', 'time', 'cost'] }
    ])
    const byCost = goal({ tradeoffs: { metrics: [time, cost], order: ['cost'] } })
    expect(compare(rows, { adaptive: byCost }).selection).toMatchObject({
      kind: 'ask',
      reason: 'order_unresolved'
    })
  })

  it('leaves the range open while readings are missing', () => {
    const compared = compare([...FOUR.slice(0, 3), row(4, { metric: twice(75), time: [40] })])
    expect(compared.of(4)).toMatchObject({
      standing: 'frontier',
      measures: { time: { value: 40, low: null, high: null, readings: 1, needed: 2 } }
    })
  })

  it('never picks a result whose own number was not read enough, nor lets it stop an order', () => {
    const unread = row(5, { metric: 'the command did not finish', time: twice(1) })
    const lucky = row(6, { metric: [99], time: twice(1) })
    const adaptive = goal({ tradeoffs: { metrics: [time], order: ['metric'] } })
    const compared = compare([...FOUR, unread, lucky], { adaptive })
    for (const seq of [5, 6]) {
      expect(compared.of(seq)).toMatchObject({ standing: 'inconclusive', selectable: false })
      expect(compared.of(seq).reasons).toContainEqual({
        code: 'constraint_unknown',
        subject: 'host:measured'
      })
    }
    expect(compared.selection).toMatchObject({ kind: 'selected', checkpoint: 1 })
  })

  it('excludes nothing by a difference that readings overlap on', () => {
    const noisy = (values: number[]) => [
      ...FOUR.slice(0, 3),
      row(4, { metric: values, time: twice(40) })
    ]
    const near = compare(noisy([75, 81])).of(4)
    expect(near.dominatedBy.map(({ checkpoint }) => checkpoint)).toEqual([1])
    expect(near.uncertainAgainst).toEqual([2])
    expect(compare(noisy([75, 91])).of(4)).toMatchObject({
      standing: 'frontier',
      uncertainAgainst: [1, 2]
    })
  })
})

describe('mandatory checks', () => {
  it('fails a limit on one reading that misses it, and passes none on one that meets it', () => {
    const adaptive = goal({ tradeoffs: { metrics: [{ ...time, limit: 20 }] } })
    const [missed, met] = [[30], [10]].map((taken, index) =>
      row(index + 5, { metric: twice(75), time: taken })
    )
    const compared = compare([...FOUR, ...(missed && met ? [missed, met] : [])], { adaptive })
    expect(compared.of(5)).toMatchObject({
      standing: 'infeasible',
      reasons: [{ code: 'limit_failed', subject: 'time' }]
    })
    expect(compared.of(6)).toMatchObject({
      standing: 'inconclusive',
      selectable: false,
      reasons: [{ code: 'limit_unknown', subject: 'time' }]
    })
  })

  it('drops a failed check or limit first, so its values exclude nobody', () => {
    const adaptive = goal({ tradeoffs: { metrics: [{ ...time, limit: 20 }] } }, [lint])
    const failed = point(5, 99, 1, {
      unmet: [{ kind: 'constraint', id: 'lint', status: 'failed' }]
    })
    const compared = compare([...FOUR, failed], { adaptive })
    expect(compared.of(5)).toMatchObject({
      standing: 'infeasible',
      selectable: false,
      reasons: [{ code: 'constraint_failed', subject: 'check:lint' }]
    })
    expect(compared.of(1).reasons).toEqual([{ code: 'limit_failed', subject: 'time' }])
    expect(compared.selection).toMatchObject({ kind: 'ask', options: [2, 3] })
    expect(resultReasonText({ code: 'constraint_failed', subject: 'check:lint' }, adaptive)).toBe(
      'Lint failed'
    )
    expect(resultReasonText({ code: 'limit_failed', subject: 'time' }, adaptive)).toBe(
      'Duration misses its limit'
    )
  })

  it('drops files whose newest check failed, even when nothing else was measured then', () => {
    const again = row(
      5,
      {},
      { contents: 'files-1', unmet: [{ kind: 'constraint', id: 'lint', status: 'failed' }] }
    )
    const compared = compare([...FOUR, again], { adaptive: goal({}, [lint]) })
    expect(compared.of(5)).toMatchObject({ standing: 'infeasible', replaces: [1] })
    expect(compared.selection).toMatchObject({ kind: 'ask', options: [2, 3] })
  })

  it('holds a floor on a second quality number, however good the rest is', () => {
    const adaptive = goal({ tradeoffs: { metrics: [time, { ...floor, limit: 70 }] } })
    const recalled = (seq: number, quality: number, recall: number) =>
      row(seq, { metric: twice(quality), time: twice(5), recall: twice(recall) })
    const compared = compare([recalled(1, 80, 70), recalled(2, 99, 69)], { adaptive })
    expect(compared.of(2).reasons).toEqual([{ code: 'limit_failed', subject: 'recall' }])
    expect(compared.selection).toMatchObject({ kind: 'selected', checkpoint: 1 })
  })

  it.each([
    [
      'protected-paths',
      'infeasible',
      { code: 'constraint_failed', subject: 'host:protected-paths' }
    ],
    ['attempt-unfinished', 'inconclusive', { code: 'constraint_unknown', subject: 'host:attempt' }],
    ['workspace-unknown', 'inconclusive', { code: 'constraint_unknown', subject: 'host:workspace' }]
  ] as const)('never picks files in doubt because of %s', (doubt, standing, reason) => {
    const compared = compare([...FOUR, point(5, 99, 1, { measures: { doubts: [doubt] } })])
    expect(compared.of(5)).toMatchObject({ standing, selectable: false, reasons: [reason] })
    expect(compared.selection).toMatchObject({ kind: 'ask', options: [1, 2, 3] })
  })
})

describe('results from before a change', () => {
  const only = goal()
  it.each<[string, AdaptiveLoopConfig, ComparisonReason[]]>([
    [
      "a trade-off's direction, smallest change or limit",
      goal({ tradeoffs: { metrics: [{ ...time, minimumChange: 5, limit: 60 }], order: ['time'] } }),
      []
    ],
    [
      "a trade-off's command",
      goal({ tradeoffs: { metrics: [{ ...time, command: 'time --all' }] } }),
      [{ code: 'basis_mismatch', subject: 'objective' }]
    ],
    [
      'a trade-off nobody measured yet',
      goal({ tradeoffs: { metrics: [time, cost] } }),
      [{ code: 'basis_mismatch', subject: 'objective' }]
    ],
    [
      "the goal's own smallest change",
      goal({ minimumChange: 3 }),
      [{ code: 'basis_mismatch', subject: 'objective' }]
    ],
    ['a new constraint', goal({}, [lint]), [{ code: 'constraint_unknown', subject: 'check:lint' }]]
  ])('are judged again after a change of %s', (_, adaptive, reasons) => {
    expect(compare([point(1, 90, 30)], { adaptive, before: only }).of(1).reasons).toEqual(reasons)
  })

  it('stop counting on another machine, or on one nobody recorded', () => {
    const compared = compare([
      point(1, 99, 1, { measures: { environment: 'old-mac' } }),
      point(2, 99, 1, { measures: { environment: null } }),
      row(3, {}, { measures: null }),
      point(4, 80, 15)
    ])
    expect(compared.of(1).reasons).toEqual([{ code: 'basis_mismatch', subject: 'environment' }])
    expect(compared.of(2).reasons).toEqual([{ code: 'basis_unknown', subject: 'environment' }])
    expect(compared.of(3)).toMatchObject({ standing: 'not-comparable', spendingIsKnown: false })
    expect(compared).toMatchObject({
      baseline: 4,
      selection: { kind: 'selected', checkpoint: 4, reason: 'only_candidate' }
    })
  })
})

describe('results that went away', () => {
  const without = (...seqs: number[]) =>
    FOUR.map((entry) =>
      seqs.includes(entry.seq) ? { ...entry, withdrawnReason: 'not reproduced' } : entry
    )

  it('lets what a withdrawn result had excluded come back', () => {
    expect(standings(compare(without(2)))).toEqual([
      'frontier',
      'withdrawn',
      'frontier',
      'dominated'
    ])
    expect(standings(compare(without(1, 2)))).toEqual([
      'withdrawn',
      'withdrawn',
      'frontier',
      'frontier'
    ])
  })

  it.each([
    ['released', { code: 'withdrawn', subject: 'files_released' }],
    ['missing', { code: 'withdrawn', subject: 'files_missing' }],
    ['incomplete', { code: 'withdrawn', subject: 'files_incomplete' }]
  ] as const)('never picks a result whose files are %s', (files, reason) => {
    const compared = compare([point(1, 99, 1, { files }), ...FOUR.slice(1)])
    expect(compared.of(1)).toMatchObject({ selectable: false, reasons: [reason] })
  })
})

describe("the person's choice", () => {
  const chosen = { kind: 'selected', reason: 'user_choice' }
  const lapsed = { kind: 'ask', reason: 'choice_no_longer_valid' }

  it('stands over the order and over a result that beats it', () => {
    const adaptive = goal({ tradeoffs: { metrics: [time], order: ['time'] } })
    expect(compare(FOUR, { adaptive, choice: 4 }).selection).toEqual({ ...chosen, checkpoint: 4 })
  })

  it('lapses without a new winner once it is withdrawn or a new constraint is unproven', () => {
    const withdrawn = FOUR.map((entry) =>
      entry.seq === 2 ? { ...entry, withdrawnReason: 'not reproduced' } : entry
    )
    expect(compare(withdrawn, { choice: 2 }).selection).toEqual({ ...lapsed, options: [1, 3] })
    expect(
      compare(FOUR, { choice: 2, before: goal(), adaptive: goal({}, [lint]) }).selection
    ).toEqual({ ...lapsed, options: [] })
  })

  it.each<[string, Record<string, Readings>, object]>([
    ['as good', { metric: [80, 80.5], time: twice(15) }, { ...chosen, checkpoint: 5 }],
    ['noisier', { metric: [79, 81.5], time: twice(15) }, { ...chosen, checkpoint: 5 }],
    ['worse', { metric: twice(60), time: twice(15) }, lapsed],
    ['unreadable', { metric: 'the command did not finish', time: null }, lapsed],
    ['untried', { metric: null, time: null }, { ...chosen, checkpoint: 2 }]
  ])('follows its files to a newer measurement that is %s', (_, readings, selection) => {
    const again = row(5, readings, { contents: 'files-2' })
    const compared = compare([...FOUR, again], { choice: 2 })
    expect(compared.selection).toMatchObject(selection)
    expect(compared.results).toHaveLength(4)
  })

  it('does not carry over to a newer measurement of another kind', () => {
    const before = goal()
    const adaptive = goal({ minimumChange: 3 })
    const again = point(5, 80, 15, { contents: 'files-2', objectiveRevision: 2 })
    expect(compare([...FOUR, again], { before, adaptive, choice: 2 }).selection).toMatchObject(
      lapsed
    )
  })
})

it('treats restored files as the ones they came from, whatever the notes beside them say', () => {
  const restored = point(5, 81, 14, { parentSeq: 2, measures: { sameFilesAs: 2 } })
  const later = point(6, 79, 16, { contents: 'files-5', parentSeq: 5 })
  const compared = compare([...FOUR, restored, later])
  expect(compared.of(6).replaces).toEqual([2, 5])
  expect(compared.results.map(({ checkpoint }) => checkpoint)).toEqual([1, 3, 4, 6])
  expect(compared.current).toBe(6)
})

it('compares the results of separate workers alike, in any order', () => {
  const adaptive = goal()
  const objective = reviseObjective(null, adaptive, 0)
  const rules = resultRules(adaptive, objective, 'mac')
  if (!rules) {
    throw new Error('the goal has no trade-offs')
  }
  const candidates = FOUR.map((entry) => {
    const worker = entry.seq % 2 === 0 ? 'worker-a' : 'worker-b'
    return {
      ...checkpointCandidate(rules, entry, objective),
      id: `${worker}:checkpoint:${entry.seq}`,
      parentId: `${worker}:start`
    }
  })
  const picks = { chosenId: null, incumbentId: null }
  const standing = (ordered: typeof candidates) =>
    Object.fromEntries(
      compareResults(rules, ordered, picks).report.rows.map((entry) => [entry.id, entry.standing])
    )
  expect(standing(candidates)).toEqual({
    'worker-b:checkpoint:1': 'frontier',
    'worker-a:checkpoint:2': 'frontier',
    'worker-b:checkpoint:3': 'frontier',
    'worker-a:checkpoint:4': 'dominated'
  })
  expect(standing(candidates.toReversed())).toEqual(standing(candidates))
})

describe('the results of a race on a goal of checks', () => {
  const ids = ['tests', 'lint', 'types']
  const adaptive: AdaptiveLoopConfig = {
    version: 1,
    evidenceScope: 'loop',
    objective: {
      kind: 'complete',
      signals: [...ids, 'optional'].map((id) => ({
        id,
        required: id !== 'optional',
        runWhen: 'every-iteration',
        probe: { kind: 'command', command: id, timeoutSeconds: 60 }
      }))
    }
  }
  /** Each row lists the checks that pass, or null for one nobody could run. */
  function race(...rows: Record<string, boolean | null>[]) {
    const objective = reviseObjective(null, adaptive, 0)
    const rules = resultRules(adaptive, objective, 'mac', raceMetrics(adaptive.objective))
    if (!rules) {
      throw new Error('the goal has nothing to compare')
    }
    const candidates = rows.map((passes, index) => {
      const readings = Object.fromEntries(
        Object.entries(passes).map(([id, isPassed]) => [
          id,
          isPassed === null ? 'timed out' : [isPassed ? 1 : 0]
        ])
      )
      const taken = row(index + 1, readings)
      const metrics = Object.fromEntries(
        Object.entries(taken.measures?.metrics ?? {}).map(([id, metric]) => [
          id,
          { ...metric, unit: 'pass' }
        ])
      )
      const measures = taken.measures && { ...taken.measures, metrics }
      return checkpointCandidate(rules, { ...taken, measures }, objective)
    })
    return compareResults(rules, candidates, { chosenId: null, incumbentId: 'checkpoint:1' })
  }
  const start = { tests: false, lint: true, types: false }

  it('selects a result that passes more and breaks nothing', () => {
    const { selection } = race(start, { tests: true, lint: true, types: false })
    expect(selection).toMatchObject({ kind: 'selected', id: 'checkpoint:2' })
  })

  it('asks when a result fixes two checks and breaks a third', () => {
    const { selection } = race(start, { tests: true, lint: false, types: true })
    expect(selection).toMatchObject({ kind: 'ask', options: ['checkpoint:1', 'checkpoint:2'] })
  })

  it('selects one of two results that pass everything, without a question', () => {
    const all = { tests: true, lint: true, types: true }
    const { selection, report } = race(start, all, { ...all, optional: false })
    expect(selection).toMatchObject({ kind: 'selected', reason: 'equivalent' })
    expect(report.rows.map(({ standing }) => standing)).toEqual([
      'dominated',
      'frontier',
      'frontier'
    ])
  })

  it('never offers a result with a required check nobody could run', () => {
    const { report } = race(start, { tests: true, lint: true, types: null })
    expect(report.rows[1]?.selectable).toBe(false)
  })
})

it('compares a plain number in a race, although a loop compares only trade-offs', () => {
  const adaptive = goal({ tradeoffs: undefined })
  const objective = reviseObjective(null, adaptive, 0)
  expect(resultRules(adaptive, objective, 'mac')).toBeNull()
  const rules = resultRules(adaptive, objective, 'mac', raceMetrics(adaptive.objective))
  if (!rules) {
    throw new Error('the goal has nothing to compare')
  }
  const candidates = [80, 80.5, 90].map((score, index) =>
    checkpointCandidate(rules, row(index + 1, { metric: twice(score) }), objective)
  )
  const picks = { chosenId: null, incumbentId: 'checkpoint:1' }
  expect(compareResults(rules, candidates, picks).selection).toMatchObject({ id: 'checkpoint:3' })
  // half a point is less than the smallest change that counts
  expect(compareResults(rules, candidates.slice(0, 2), picks).selection).toMatchObject({
    id: 'checkpoint:1'
  })
})
