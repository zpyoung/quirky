import { describe, expect, it } from 'vitest'
import type { AdaptiveLoopStatus } from './adaptive-loop-status'
import {
  adaptiveLoopStatus,
  adaptiveLoopView,
  adaptiveTrend,
  hasUnknownGoal
} from './adaptive-loop-view'
import {
  completeObjective,
  improveObjective,
  maintainObjective,
  makeAdaptiveLoop,
  makeExplanation,
  makeReading,
  pendingRestore,
  unlabelledObjective
} from './adaptive-loop.test-fixture'
import { tradeoffObjective } from './loop-result-comparison.test-fixture'
import type { LoopSnapshot } from './loop-types'

const NOW = 10_000
const complete = (
  overrides: Partial<LoopSnapshot>,
  explanation: Parameters<typeof makeExplanation>[0] | null = {}
): LoopSnapshot =>
  makeAdaptiveLoop(completeObjective, explanation && makeExplanation(explanation), overrides)
const maintain = (
  explanation: Parameters<typeof makeExplanation>[0],
  overrides: Partial<LoopSnapshot> = {}
): LoopSnapshot => makeAdaptiveLoop(maintainObjective, makeExplanation(explanation), overrides)
const iteration = (phase: NonNullable<LoopSnapshot['currentIteration']>['phase']) => ({
  currentIteration: { n: 5, phase, startedAt: 9000 }
})
const failedCheck = { kind: 'signal' as const, id: 'check-1', status: 'failed' as const }
const inBounds = { progress: 'no-material-change' as const, current: makeReading(120) }

describe('adaptiveLoopStatus', () => {
  it.each<[string, LoopSnapshot, AdaptiveLoopStatus]>([
    ['the agent is working', complete(iteration('working')), 'working'],
    ['the host is checking', complete(iteration('checking')), 'checking'],
    ['more readings are needed', complete({}, { outcome: 'observing' }), 'checking'],
    ['nothing has run yet', complete({ iterationsCompleted: 0 }, null), 'waiting'],
    ['the next iteration is due', complete({}), 'waiting'],
    [
      'its first check failed',
      complete({}, { progress: 'unknown', unmet: [failedCheck] }),
      'waiting'
    ],
    ['a number is in bounds', maintain({ ...inBounds, nextObservationAt: NOW + 1 }), 'healthy'],
    [
      'its next sample is overdue',
      maintain({ ...inBounds, nextObservationAt: 1 }),
      'result-unknown'
    ],
    ['a number has no reading', maintain({ nextObservationAt: NOW + 1 }), 'result-unknown'],
    [
      'a person must decide',
      complete({ state: 'paused', ownerDecisions: { pending: pendingRestore } }),
      'decision'
    ],
    ['the agent needs a person', complete({ state: 'needs-you' }), 'blocked'],
    ['the agent crashed', complete({ state: 'paused', pauseReason: 'crashed' }), 'blocked'],
    ['the user paused it', complete({ state: 'paused', pauseReason: 'user' }), 'paused'],
    ['a cap ended it', complete({ state: 'paused', pauseReason: 'cap-cost' }), 'best-effort'],
    [
      'a cap ended a healthy loop',
      maintain(inBounds, { state: 'paused', pauseReason: 'cap-time' }),
      'paused'
    ],
    [
      'the host proved the goal',
      complete({ state: 'completed' }, { outcome: 'succeeded' }),
      'verified'
    ],
    ['it completed without proof', complete({ state: 'completed' }), 'result-unknown'],
    [
      'the proof is about an earlier goal',
      complete({ state: 'completed' }, { outcome: 'succeeded', objectiveRevision: 0 }),
      'result-unknown'
    ],
    [
      'protected paths could not be diffed',
      makeAdaptiveLoop(
        completeObjective,
        makeExplanation({ outcome: 'succeeded' }),
        { state: 'completed' },
        { config: { protectedPaths: ['secrets/**'] } }
      ),
      'result-unknown'
    ],
    [
      'nobody saw an approved change finish',
      complete({
        state: 'paused',
        ownerDecisions: { last: { id: 'd', kind: 'restore', state: 'unknown', at: 9999 } }
      }),
      'result-unknown'
    ],
    [
      'it samples again after a change nobody saw finish',
      maintain(
        { ...inBounds, nextObservationAt: NOW + 1 },
        { ownerDecisions: { last: { id: 'd', kind: 'restore', state: 'unknown', at: 999 } } }
      ),
      'healthy'
    ],
    ['the user stopped it', complete({ state: 'stopped' }, { outcome: 'succeeded' }), 'stopped']
  ])('when %s', (_name, loop, status) => {
    expect(adaptiveLoopStatus(loop, NOW)).toBe(status)
  })

  it('says nothing about a Standard loop', () => {
    const loop = complete({})
    delete loop.config.adaptive
    expect(adaptiveLoopStatus(loop, NOW)).toBeUndefined()
    expect(hasUnknownGoal(loop)).toBe(false)
  })

  it('marks a goal from a newer host as unknown instead of describing it', () => {
    const loop = complete({})
    loop.config.adaptive = JSON.parse(
      '{"version":2,"evidenceScope":"loop","objective":{"kind":"explore"}}'
    )
    expect(hasUnknownGoal(loop)).toBe(true)
    expect(adaptiveLoopView(loop, NOW)).toBeNull()
  })
})

describe('adaptiveLoopView', () => {
  it('names why a capped loop is only a best effort', () => {
    const paused = { state: 'paused' as const, pauseReason: 'cap-iterations' as const }
    const reading = { baseline: makeReading(180), current: makeReading(140) }
    const reasonOf = (loop: LoopSnapshot) => adaptiveLoopView(loop, NOW)?.bestEffort
    expect(reasonOf(makeAdaptiveLoop(improveObjective, makeExplanation(reading), paused))).toBe(
      'target-not-met'
    )
    expect(reasonOf(makeAdaptiveLoop(improveObjective, makeExplanation(), paused))).toBe(
      'result-unknown'
    )
    const noTarget = { ...improveObjective, target: undefined }
    expect(reasonOf(makeAdaptiveLoop(noTarget, makeExplanation(reading), paused))).toBe('no-target')
    expect(reasonOf(complete(paused, { progress: 'unknown', unmet: [failedCheck] }))).toBe(
      'target-not-met'
    )
  })

  it('keeps an unmeasured check apart from a passing one', () => {
    const view = adaptiveLoopView(
      complete({}, { unmet: [{ kind: 'signal', id: 'check-1', status: 'unavailable' }] }),
      NOW
    )
    expect(view?.checks).toMatchObject([{ id: 'check-1', result: 'unknown' }])
    expect(adaptiveLoopView(complete({}), NOW)?.checks[0].result).toBe('pass')
    expect(adaptiveLoopView(complete({}, null), NOW)?.checks[0].result).toBe('unknown')
  })

  it('names an unlabelled check by what it runs or asks, never by its id', () => {
    const loop = makeAdaptiveLoop(
      unlabelledObjective,
      makeExplanation(),
      {},
      {
        goal: {
          constraints: [
            {
              id: 'constraint-1',
              probe: {
                kind: 'command',
                command: 'cd app\npnpm lint --token abc123xyz',
                timeoutSeconds: 60
              }
            }
          ]
        }
      }
    )
    expect(adaptiveLoopView(loop, NOW)?.checks.map(({ label }) => label)).toEqual([
      'pnpm test parser',
      'No test was skipped',
      'cd app pnpm lint --token [redacted]'
    ])
  })

  it('asks for unmeasured usage instead of telling the user to resume', () => {
    const paused = { state: 'paused' as const, pauseReason: 'ask-before-next' as const }
    const nextOf = (pauseDetail?: string) =>
      adaptiveLoopView(complete({ ...paused, pauseDetail }), NOW)?.next.code
    expect(nextOf('usage-unmeasured')).toBe('accept-usage')
    expect(nextOf()).toBe('resume')
  })

  it('does not send the user to a check when it was the critic that gave no answer', () => {
    const paused = { state: 'paused' as const, pauseReason: 'measurement-unavailable' as const }
    const nextOf = (pauseDetail?: string) =>
      adaptiveLoopView(complete({ ...paused, pauseDetail }), NOW)?.next.code
    expect(nextOf('critic-unavailable')).toBe('resume')
    expect(nextOf()).toBe('fix-measurement')
  })

  it('says that resuming keeps the files when an earlier result was better', () => {
    const paused = { state: 'paused' as const, pauseReason: 'checkpoint-recovery' as const }
    expect(adaptiveLoopView(complete(paused), NOW)?.next.code).toBe('keep-files')
  })

  it('asks for an answer to the race before anything else a paused loop waits for', () => {
    const nextOf = (state: 'needs-choice' | 'interrupted' | 'kept') =>
      adaptiveLoopView(
        complete({
          state: 'paused',
          pauseReason: 'cap-iterations',
          race: { id: 'race-1', revision: 1, state, workers: { total: 2, working: 0 } }
        }),
        NOW
      )?.next.code
    expect(nextOf('needs-choice')).toBe('answer-race')
    expect(nextOf('interrupted')).toBe('answer-race')
    expect(nextOf('kept')).toBe('raise-limit')
  })

  it('asks for the preferred result only when a loop ended with some to choose from', () => {
    const nextOf = (overrides: Partial<LoopSnapshot>, options = 3) =>
      adaptiveLoopView(
        complete({ resultQuestion: { reason: 'choice_no_longer_valid', options }, ...overrides }),
        NOW
      )?.next.code
    expect(nextOf({ state: 'completed' })).toBe('choose-result')
    expect(nextOf({ state: 'stopped' }, 0)).toBe('none')
    expect(nextOf({ state: 'paused', pauseReason: 'cap-iterations' })).toBe('raise-limit')
  })

  it('checks the limit of a trade-off, and claims nothing about one without a limit', () => {
    const metrics = (tradeoffObjective.tradeoffs?.metrics ?? []).flatMap((time) => [
      time,
      { ...time, id: 'size', label: 'Size', limit: 20 }
    ])
    const loop = makeAdaptiveLoop(
      { ...tradeoffObjective, tradeoffs: { metrics } },
      makeExplanation({ unmet: [{ kind: 'constraint', id: 'size', status: 'failed' }] })
    )
    expect(adaptiveLoopView(loop, NOW)?.checks).toEqual([
      { id: 'size', label: 'Size', kind: 'constraint', required: true, result: 'fail' }
    ])
  })

  it('shows the checks of a queue as passed once every item is proven', () => {
    const queue = makeAdaptiveLoop(
      completeObjective,
      makeExplanation({ outcome: 'succeeded', scope: null }),
      {
        state: 'completed',
        queue: [{ id: 'item-1', position: 0, body: 'Add the endpoint', state: 'done' }]
      },
      {
        config: { promptSource: { kind: 'queue', repeatQueue: false } },
        goal: { evidenceScope: 'queue-item' }
      }
    )
    expect(adaptiveLoopView(queue, NOW)).toMatchObject({
      status: 'verified',
      checks: [{ id: 'check-1', result: 'pass' }]
    })
  })
})

describe('adaptiveTrend', () => {
  type Explained = Parameters<typeof makeExplanation>[0]
  const measured = (
    n: number,
    values: (number | null)[],
    explanation: Explained | null = {},
    objectiveRevision = 2
  ) => {
    const observations = values.map((value, index) => ({
      seq: n * 10 + index,
      at: n * 10 + index,
      objectiveRevision,
      signalId: 'metric',
      reliability: 'sampled' as const,
      value:
        value === null
          ? { kind: 'unknown' as const, reason: 'timed out' }
          : { kind: 'reading' as const, value, unit: 'ms' }
    }))
    const evidence = observations.map(({ seq }) => seq)
    return {
      n,
      attempt: 0,
      adaptive: {
        observations,
        decision: explanation && {
          at: n * 10 + 9,
          explanation: makeExplanation({ evidence, ...explanation })
        }
      }
    }
  }
  const verdicts = (
    kind: 'improve' | 'maintain',
    iterations: Parameters<typeof adaptiveTrend>[0]
  ) => adaptiveTrend(iterations, kind, 2).map(({ value, verdict }) => [value, verdict])

  it('keeps a gap for a failed reading and drops readings of an earlier goal', () => {
    expect(
      adaptiveTrend(
        [
          measured(3, [null], { progress: 'unknown' }),
          measured(2, [140, 139], { progress: null }),
          measured(1, [180], {}, 1)
        ],
        'improve',
        2
      )
    ).toEqual([
      { iteration: { n: 2, attempt: 0 }, at: 21, value: 139, verdict: 'first' },
      { iteration: { n: 3, attempt: 0 }, at: 30, value: null, verdict: 'unknown' }
    ])
  })

  it('repeats what the host decided, which compares with the best result and not the last', () => {
    expect(
      verdicts('improve', [
        measured(1, [120], { progress: 'regression' }),
        measured(2, [110], { progress: 'regression' }),
        measured(3, [80], { progress: 'progress' })
      ])
    ).toEqual([
      [120, 'regression'],
      [110, 'regression'],
      [80, 'progress']
    ])
  })

  it('says nothing about a reading that no decision has used yet', () => {
    expect(
      verdicts('improve', [
        measured(1, [120], null),
        measured(2, [110], { progress: 'progress', evidence: [10] })
      ])
    ).toEqual([
      [120, 'unknown'],
      [110, 'unknown']
    ])
  })

  it('takes a watched number as healthy only by the bounds the host used', () => {
    const target = { kind: 'target' as const, id: 'metric', status: 'failed' as const }
    expect(
      verdicts('maintain', [
        measured(1, [190]),
        measured(2, [190], { unmet: [target] }),
        measured(3, [120], { unmet: [failedCheck] })
      ])
    ).toEqual([
      [190, 'in-bounds'],
      [190, 'out-of-bounds'],
      [120, 'in-bounds']
    ])
  })
})
