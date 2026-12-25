import { describe, expect, it } from 'vitest'
import {
  AdaptiveLoopConfigSchema,
  reviseObjective,
  type AdaptiveLoopConfig,
  type ImproveObjective,
  type LoopObjective
} from './adaptive-objective'
import { parseMetricReading } from './adaptive-observation'

const metric = { command: 'bench', timeoutSeconds: 60, unit: 'ms' }
const signal = {
  id: 'tests',
  required: true,
  runWhen: 'every-iteration' as const,
  probe: { kind: 'command' as const, command: 'pnpm test', timeoutSeconds: 60 }
}
const judgedReport = {
  id: 'quality',
  required: true,
  runWhen: 'every-iteration' as const,
  probe: {
    kind: 'rubric' as const,
    rubric: {
      rubric: {
        version: 1 as const,
        id: 'brief',
        revision: 1,
        criteria: [
          {
            id: 'covered',
            name: 'The new code is covered',
            role: 'mandatory' as const,
            anchors: [
              { score: 0, observable: 'No test runs it' },
              { score: 1, observable: 'A test runs it' }
            ],
            passAt: 1,
            evidence: ['test-report' as const]
          }
        ],
        minimumScored: 0
      },
      artifacts: [{ id: 'checks', kind: 'test-report' as const }],
      maxSamples: 1 as const,
      pairwise: false
    }
  }
}
const adaptive = (
  objective: LoopObjective,
  overrides: Partial<AdaptiveLoopConfig> = {}
): AdaptiveLoopConfig => ({ version: 1, evidenceScope: 'loop', objective, ...overrides })
const improve: ImproveObjective = {
  kind: 'improve',
  metric,
  direction: 'decrease',
  minimumChange: 5
}
const seconds = {
  id: 'time',
  command: 'time',
  timeoutSeconds: 60,
  unit: 's',
  direction: 'decrease' as const,
  minimumChange: 2
}
const tradingOff = (
  change: Partial<typeof seconds & { limit: number; label: string }> = {},
  order?: string[]
): AdaptiveLoopConfig =>
  adaptive({
    ...improve,
    tradeoffs: { metrics: [{ ...seconds, ...change }], ...(order ? { order } : {}) }
  })
const requirements = {
  version: 1 as const,
  objectiveId: 'objective-7',
  revision: 1,
  required: [{ id: 'REQ-1', digest: 'sha256:aaa' }]
}

describe('AdaptiveLoopConfigSchema', () => {
  it.each([
    ['a version it does not know', { ...adaptive(improve), version: 2 }],
    [
      'a Complete objective with nothing required',
      adaptive({ kind: 'complete', signals: [{ ...signal, required: false }] })
    ],
    [
      'a signal filed under the metric id',
      adaptive({ kind: 'complete', signals: [{ ...signal, id: 'metric' }] })
    ],
    [
      'a requirement no required signal proves',
      adaptive({ kind: 'complete', signals: [signal], requirements })
    ],
    [
      'a signal proving an unapproved requirement',
      adaptive({ kind: 'complete', signals: [{ ...signal, requirementIds: ['REQ-9'] }] })
    ],
    [
      'bounds with no limit',
      adaptive({
        kind: 'maintain',
        metric,
        healthy: {},
        sampleEveryMinutes: 5,
        recovery: { consecutiveSamples: 1 }
      })
    ],
    ['a queue item that could never finish', adaptive(improve, { evidenceScope: 'queue-item' })],
    ["a trade-off filed under the goal's own metric", tradingOff({ id: 'metric' })],
    [
      'a trade-off filed under the id of a constraint',
      { ...tradingOff(), constraints: [{ id: 'time', probe: signal.probe }] }
    ],
    ['an order that names a number nobody measures', tradingOff({}, ['cost'])],
    ['an order that names a number twice', tradingOff({}, ['time', 'metric', 'time'])],
    [
      'trade-offs between the results of one queue item',
      adaptive(
        { ...improve, target: 50, tradeoffs: { metrics: [seconds] } },
        { evidenceScope: 'queue-item' }
      )
    ],
    ['a test report no command writes', adaptive({ kind: 'complete', signals: [judgedReport] })]
  ])('rejects %s', (_, config) => {
    expect(AdaptiveLoopConfigSchema.safeParse(config).success).toBe(false)
  })

  it.each([
    ['a command signal', adaptive({ kind: 'complete', signals: [judgedReport, signal] })],
    [
      'a constraint',
      adaptive(
        { kind: 'complete', signals: [judgedReport] },
        { constraints: [{ id: 'lint', probe: signal.probe }] }
      )
    ]
  ])('accepts a test report written by %s', (_, config) => {
    expect(AdaptiveLoopConfigSchema.safeParse(config).success).toBe(true)
  })
})

describe('reviseObjective', () => {
  it('keeps the revision of an unchanged objective and the evidence of a renamed one', () => {
    const current = adaptive({ kind: 'complete', signals: [signal] })
    const first = reviseObjective(null, current, 0)
    expect(first).toEqual({ revision: 1, since: { tests: 1 } })
    expect(reviseObjective({ adaptive: current, objective: first }, current, 1)).toBe(first)
    const renamed = adaptive({ kind: 'complete', signals: [{ ...signal, label: 'Unit tests' }] })
    expect(reviseObjective({ adaptive: current, objective: first }, renamed, 1)).toEqual({
      revision: 2,
      since: { tests: 1 }
    })
  })

  it('asks for fresh evidence of everything when the evidence scope changes', () => {
    const current = adaptive({ kind: 'complete', signals: [signal] })
    const objective = reviseObjective(null, current, 0)
    expect(
      reviseObjective(
        { adaptive: current, objective },
        { ...current, evidenceScope: 'queue-item' },
        1
      )
    ).toEqual({ revision: 2, since: { tests: 2 } })
  })

  it('judges a rubric again when a command, a constraint or the prompt it rests on changes', () => {
    const current = adaptive({ kind: 'complete', signals: [judgedReport, signal] })
    const previous = { adaptive: current, objective: reviseObjective(null, current, 0) }
    const stricter = { ...signal, probe: { ...signal.probe, command: 'pnpm test --coverage' } }
    const own = {
      ...judgedReport,
      probe: {
        ...judgedReport.probe,
        rubric: { ...judgedReport.probe.rubric, requirements: 'Cover the new code' }
      }
    }
    const independent = adaptive({ kind: 'complete', signals: [own, signal] })
    const settled = { adaptive: independent, objective: reviseObjective(null, independent, 0) }

    expect(
      reviseObjective(
        previous,
        adaptive({ kind: 'complete', signals: [judgedReport, stricter] }),
        1
      ).since
    ).toEqual({ quality: 2, tests: 2 })
    expect(
      reviseObjective(
        previous,
        { ...current, constraints: [{ id: 'lint', probe: signal.probe }] },
        1
      ).since
    ).toEqual({ quality: 2, tests: 1, lint: 2 })
    expect(reviseObjective(previous, current, 1, true).since).toEqual({ quality: 2, tests: 1 })
    expect(reviseObjective(settled, independent, 1, true)).toBe(settled.objective)
  })
})

describe('an Improve goal that trades one number for another', () => {
  const since = (before: AdaptiveLoopConfig, after: AdaptiveLoopConfig) =>
    reviseObjective({ adaptive: before, objective: reviseObjective(null, before, 0) }, after, 1)
      .since

  it('keeps the readings of the goal when a trade-off is added, and of a trade-off judged anew', () => {
    expect(AdaptiveLoopConfigSchema.safeParse(tradingOff({}, ['time', 'metric'])).success).toBe(
      true
    )
    expect(since(adaptive(improve), tradingOff())).toEqual({ metric: 1, time: 2 })
    expect(
      since(tradingOff(), tradingOff({ limit: 20, minimumChange: 5, label: 'Duration' }, ['time']))
    ).toEqual({ metric: 1, time: 1 })
  })

  it('voids only the readings of a trade-off that is measured another way', () => {
    expect(since(tradingOff(), tradingOff({ command: 'time --all' }))).toEqual({
      metric: 1,
      time: 2
    })
  })
})

describe('an Improve goal that compares versions', () => {
  const comparison = { ...judgedReport.probe.rubric, pairwise: true }
  const constraints = [{ id: 'lint', probe: signal.probe }]
  const compared = adaptive({ ...improve, comparison }, { constraints })
  const isValid = (config: AdaptiveLoopConfig) => AdaptiveLoopConfigSchema.safeParse(config).success

  it('needs pairwise judging, its own id and a command for a test report', () => {
    expect(isValid(compared)).toBe(true)
    expect(isValid(adaptive({ ...improve, comparison }))).toBe(false)
    expect(
      isValid(
        adaptive({ ...improve, comparison: { ...comparison, pairwise: false } }, { constraints })
      )
    ).toBe(false)
    const taken = { constraints: [{ id: 'comparison', probe: signal.probe }] }
    expect(isValid(adaptive({ ...improve, comparison }, taken))).toBe(false)
    expect(isValid(adaptive(improve, taken))).toBe(true)
  })

  it('keeps the readings when only the comparison or the prompt changes', () => {
    const previous = { adaptive: compared, objective: reviseObjective(null, compared, 0) }
    const longer = adaptive(
      { ...improve, comparison: { ...comparison, maxSamples: 3 } },
      { constraints }
    )
    const changed = { metric: 1, lint: 1, comparison: 2 }
    expect(reviseObjective(previous, longer, 1).since).toEqual(changed)
    expect(reviseObjective(previous, compared, 1, true).since).toEqual(changed)
    expect(reviseObjective(previous, adaptive(improve, { constraints }), 1).since).toEqual({
      metric: 1,
      lint: 1
    })
  })
})

describe('parseMetricReading', () => {
  it.each([
    ['a number on the last line', 'warming up\n42.5\n', undefined, 42.5],
    ['a real zero', '0\n', undefined, 0],
    ['a nested field', 'log\n{"p95":{"ms":81}}', 'p95.ms', 81],
    ['no output', '', undefined, null],
    ['prose with a number in it', 'took 42 ms', undefined, null],
    ['a missing field', '{"p95":{}}', 'p95.ms', null],
    ['a null field', '{"p95":null}', 'p95', null],
    ['an inherited property', '{}', 'constructor.length', null]
  ])('reads %s', (_, stdout, field, expected) => {
    expect(parseMetricReading(stdout, field)).toBe(expected)
  })
})
