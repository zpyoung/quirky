import { describe, expect, it } from 'vitest'
import { decideAdaptive } from './adaptive-decision'
import type { AdaptiveLoopConfig, HardConstraint, LoopObjective } from './adaptive-objective'
import { reviseObjective } from './adaptive-objective'
import {
  JUDGED_WORKSPACE_CHANGED,
  type LoopObservation,
  type ObservationValue
} from './adaptive-observation'
import type { AdaptiveDecisionContext, DecideNextInput } from './loop-decision-rules'
import type { IterationRecord, LoopConfig, ParsedMarker } from './loop-types'
import type { PairwiseOutcome } from './rubric-pairwise'

const MINUTE = 60_000
const START = 1_000 * MINUTE
const PASS: ObservationValue = { kind: 'pass' }
const FAIL: ObservationValue = { kind: 'fail', detail: 'exit code 1' }
const UNKNOWN: ObservationValue = { kind: 'unknown', reason: 'the command did not finish' }
const DONE_CLAIM: ParsedMarker = { kind: 'done', text: 'all finished' }

const ms = (value: number): ObservationValue => ({ kind: 'reading', value, unit: 'ms' })

const baseLoop: LoopConfig = {
  promptSource: { kind: 'repeat', body: 'keep going' },
  pacing: { kind: 'on-idle' },
  sessionPolicy: 'fresh',
  done: {},
  caps: {},
  noProgress: true,
  checkpointCommits: false,
  askBeforeNext: false,
  resumeAtLimitReset: false
}

const command = (id: string) =>
  ({ kind: 'command', command: `check ${id}`, timeoutSeconds: 60 }) as const

const complete: LoopObjective = {
  kind: 'complete',
  signals: [
    { id: 'tests', required: true, runWhen: 'every-iteration', probe: command('tests') },
    { id: 'docs', required: true, runWhen: 'every-iteration', probe: command('docs') },
    { id: 'style', required: false, runWhen: 'every-iteration', probe: command('style') }
  ]
}
const latency = { command: 'bench', timeoutSeconds: 60, unit: 'ms' }
const improve: LoopObjective = {
  kind: 'improve',
  metric: latency,
  direction: 'decrease',
  minimumChange: 10,
  target: 50
}
const maintain: LoopObjective = {
  kind: 'maintain',
  metric: latency,
  healthy: { max: 100 },
  sampleEveryMinutes: 15,
  recovery: { consecutiveSamples: 2, bounds: { max: 90 } }
}
const smoke: HardConstraint = { id: 'smoke', probe: command('smoke') }

type World = {
  adaptive: AdaptiveLoopConfig
  loop: Partial<LoopConfig>
  context: AdaptiveDecisionContext
  history: IterationRecord[]
  observations: LoopObservation[]
  now: number
}

function world(
  objective: LoopObjective,
  options: { constraints?: HardConstraint[]; loop?: Partial<LoopConfig> } = {}
) {
  const itemScoped = options.loop?.promptSource?.kind === 'queue'
  const adaptive: AdaptiveLoopConfig = {
    version: 1,
    evidenceScope: itemScoped ? 'queue-item' : 'loop',
    objective,
    ...(options.constraints ? { constraints: options.constraints } : {})
  }
  const state: World = {
    adaptive,
    loop: options.loop ?? {},
    context: {
      objective: reviseObjective(null, adaptive, 0),
      observations: [],
      currentInput: 'tree:0',
      attemptsSince: 0,
      reviewedHitsThrough: 0
    },
    history: [],
    observations: [],
    now: START
  }
  let scope = 'loop'
  let round = 0
  const self = {
    state,
    claim(key: string) {
      scope = key
      return self
    },
    /** A settled iteration that left the workspace at `input`. */
    iterate(input: string, overrides: Partial<IterationRecord> = {}) {
      state.now += MINUTE
      const n = state.history.length + 1
      state.history.push({
        n,
        attempt: 0,
        startedAt: state.now - 1000,
        endedAt: state.now,
        endReason: 'settled',
        check: null,
        evaluator: null,
        diff: null,
        treeBefore: null,
        treeAfter: null,
        costUsd: null,
        markers: [],
        protectedPathHits: [],
        checkpointCommit: null,
        ...(scope === 'loop' ? {} : { queueClaim: scope }),
        ...overrides
      })
      state.context = { ...state.context, currentInput: input }
      return self
    },
    /** One measuring round over the current workspace. */
    observe(values: Record<string, ObservationValue>, evidence: string[] = []) {
      state.now += 1000
      round += 1
      const last = state.history.findLast(
        (record) => record.endReason === 'settled' && (record.queueClaim ?? 'loop') === scope
      )
      for (const [signalId, value] of Object.entries(values)) {
        state.observations.push({
          seq: state.observations.length + 1,
          round,
          at: state.now,
          iteration: last ? { n: last.n, attempt: last.attempt } : null,
          scope,
          objectiveRevision: state.context.objective.revision,
          signalId,
          source: { kind: 'command', subject: signalId },
          input: state.context.currentInput,
          value,
          reliability: value.kind === 'unknown' ? 'unavailable' : 'deterministic',
          evidence,
          outputTail: null
        })
      }
      return self
    },
    revise(next: AdaptiveLoopConfig) {
      state.context = {
        ...state.context,
        objective: reviseObjective(
          { adaptive: state.adaptive, objective: state.context.objective },
          next,
          state.context.objective.revision
        )
      }
      state.adaptive = next
      return self
    },
    wait(minutes: number) {
      state.now += minutes * MINUTE
      return self
    },
    decide(overrides: Partial<DecideNextInput> = {}) {
      const last = state.history.at(-1)
      return decideAdaptive(
        {
          loop: { ...baseLoop, ...state.loop, adaptive: state.adaptive },
          state: {
            state: 'running',
            iterationsCompleted: state.history.length,
            activeMs: 0,
            costUsd: null,
            consecutiveCrashesThisIteration: 0,
            maxIterationsGranted: null,
            lastIterationEndedAt: last?.endedAt ?? null,
            nextWallClockTickAt: null
          },
          history: state.history,
          latest: last ? { ...last, settlement: 'settled', usageLimit: null } : null,
          now: state.now,
          hold: {
            userPaused: false,
            stopRequested: null,
            awaitingApproval: false,
            connection: 'live',
            userTyping: false
          },
          adaptive: { ...state.context, observations: state.observations },
          ...overrides
        },
        state.adaptive
      )
    }
  }
  return self
}

const allPass = { tests: PASS, docs: PASS, style: PASS }
const START_ITERATION = { kind: 'start-iteration', promptSource: 'repeat' }

describe('Complete objectives', () => {
  it('measures after an iteration, and accepts only when every required signal passes', () => {
    const w = world(complete)
    expect(w.decide().action).toMatchObject(START_ITERATION)
    w.iterate('tree:1')
    expect(w.decide().action).toEqual({
      kind: 'observe',
      signals: ['tests', 'docs', 'style'],
      reason: 'verify'
    })
    w.observe({ tests: PASS, docs: FAIL, style: PASS })
    const unmet = w.decide()
    expect(unmet.action).toMatchObject(START_ITERATION)
    expect(unmet.explanation.unmet).toEqual([
      { kind: 'signal', id: 'docs', status: 'failed', detail: 'exit code 1' }
    ])
    w.iterate('tree:2').observe({ tests: PASS, docs: PASS, style: FAIL })
    const accepted = w.decide()
    expect(accepted.action).toEqual({ kind: 'complete' })
    expect(accepted.explanation).toMatchObject({
      outcome: 'succeeded',
      progress: 'progress',
      unmet: [],
      evidence: [4, 5, 6]
    })
  })

  it('never reuses a pass from before the workspace or the objective changed', () => {
    const w = world(complete).iterate('tree:1').observe(allPass)
    w.state.context = { ...w.state.context, currentInput: 'tree:edited' }
    expect(w.decide().action).toMatchObject({ kind: 'observe', reason: 'verify' })
    w.state.context = { ...w.state.context, currentInput: 'tree:1' }
    expect(w.decide().action).toEqual({ kind: 'complete' })
    w.revise({
      ...w.state.adaptive,
      objective: {
        ...complete,
        signals: complete.signals.map((signal) =>
          signal.id === 'docs' ? { ...signal, probe: command('new docs') } : signal
        )
      }
    })
    expect(w.decide().action).toEqual({ kind: 'observe', signals: ['docs'], reason: 'verify' })
  })

  it('treats a workspace it cannot identify as unproven', () => {
    const w = world(complete).iterate('tree:1')
    w.state.context = { ...w.state.context, currentInput: null }
    w.observe(allPass)
    expect(w.decide().action).toMatchObject({ kind: 'observe' })
    w.observe(allPass)
    const { action, explanation } = w.decide()
    expect(action.kind).not.toBe('complete')
    expect(explanation.unmet.map(({ status }) => status)).toEqual(['unavailable', 'unavailable'])
  })

  it('lets a worker claim request verification but not satisfy it', () => {
    const onClaim: LoopObjective = {
      kind: 'complete',
      signals: [{ id: 'e2e', required: true, runWhen: 'on-claim', probe: command('e2e') }]
    }
    const w = world(onClaim).iterate('tree:1')
    expect(w.decide().action).toMatchObject(START_ITERATION)
    expect(w.decide().explanation.unmet).toEqual([
      { kind: 'signal', id: 'e2e', status: 'unclaimed' }
    ])
    w.iterate('tree:2', { markers: [DONE_CLAIM] })
    expect(w.decide().action).toMatchObject({ kind: 'observe', signals: ['e2e'] })
    w.observe({ e2e: FAIL })
    expect(w.decide().action).toMatchObject(START_ITERATION)
  })

  it('stops a worker that neither changes anything nor claims to be done', () => {
    const w = world({
      kind: 'complete',
      signals: [{ id: 'e2e', required: true, runWhen: 'on-claim', probe: command('e2e') }]
    })
    const idle = { treeBefore: 'one', treeAfter: 'one' }
    w.iterate('tree:1', { treeBefore: 'zero', treeAfter: 'one' })
      .iterate('tree:1', idle)
      .iterate('tree:1', idle)
    expect(w.decide().action).toMatchObject(START_ITERATION)
    w.iterate('tree:1', idle)
    expect(w.decide()).toMatchObject({
      action: { kind: 'pause', reason: 'no-progress' },
      explanation: { outcome: 'best-effort', unmet: [{ id: 'e2e', status: 'unclaimed' }] }
    })
  })

  it('pauses instead of guessing when three iterations could not be measured', () => {
    const w = world(complete)
    const unreadable = { tests: UNKNOWN, docs: UNKNOWN, style: UNKNOWN }
    for (const input of ['tree:1', 'tree:2', 'tree:3']) {
      w.iterate(input).observe(unreadable).observe(unreadable)
    }
    expect(w.decide()).toMatchObject({
      action: { kind: 'pause', reason: 'measurement-unavailable' },
      explanation: { outcome: 'paused', progress: 'unknown' }
    })
  })
})

describe('a constraint that cannot be measured', () => {
  const inputs = ['tree:1', 'tree:2', 'tree:3']
  const unavailable = {
    action: { kind: 'pause', reason: 'measurement-unavailable' },
    explanation: { outcome: 'paused', unmet: [{ id: 'smoke', status: 'unavailable' }] }
  }

  it.each([true, false])(
    'pauses a Complete loop whose signals pass, with noProgress %s',
    (noProgress) => {
      const w = world(complete, { constraints: [smoke], loop: { noProgress } })
      for (const input of inputs) {
        expect(w.decide().action).toMatchObject(START_ITERATION)
        w.iterate(input)
          .observe({ ...allPass, smoke: UNKNOWN })
          .observe({ smoke: UNKNOWN })
      }
      expect(w.decide()).toMatchObject(unavailable)
    }
  )

  it('pauses a Complete loop that still waits for the worker to claim', () => {
    const w = world(
      {
        kind: 'complete',
        signals: [{ id: 'e2e', required: true, runWhen: 'on-claim', probe: command('e2e') }]
      },
      { constraints: [smoke] }
    )
    for (const input of inputs) {
      w.iterate(input).observe({ smoke: UNKNOWN }).observe({ smoke: UNKNOWN })
    }
    expect(w.decide()).toMatchObject({
      action: { kind: 'pause', reason: 'measurement-unavailable' },
      explanation: { progress: null }
    })
  })

  it('pauses an Improve loop although its metric keeps improving', () => {
    const w = world(
      { kind: 'improve', metric: latency, direction: 'decrease', minimumChange: 10 },
      { constraints: [smoke] }
    )
      .observe({ metric: ms(100), smoke: PASS })
      .observe({ metric: ms(100) })
    inputs.forEach((input, index) => {
      expect(w.decide().action).toMatchObject(START_ITERATION)
      const value = ms(80 - index * 20)
      w.iterate(input)
        .observe({ metric: value, smoke: UNKNOWN })
        .observe({ metric: value, smoke: UNKNOWN })
    })
    expect(w.decide()).toMatchObject({
      ...unavailable,
      explanation: { ...unavailable.explanation, progress: 'progress' }
    })
  })

  it.each([
    ['a signal', complete, { ...allPass, docs: FAIL }],
    ['another constraint', complete, { ...allPass, lint: FAIL }],
    ['another constraint of an unreadable metric', improve, { metric: UNKNOWN, lint: FAIL }]
  ])('stays work for the agent while %s fails', (_, objective, seen) => {
    const lint: HardConstraint = { id: 'lint', probe: command('lint') }
    const w = world(objective, { constraints: [smoke, lint], loop: { noProgress: false } })
      .observe({ metric: ms(100), smoke: PASS, lint: PASS })
      .observe({ metric: ms(100) })
    for (const input of inputs) {
      const values = { lint: PASS, ...seen, smoke: UNKNOWN }
      w.iterate(input).observe(values).observe(values)
    }
    expect(w.decide().action).toMatchObject(START_ITERATION)
  })
})

describe('an evaluator whose workspace moved on', () => {
  const unjudged: ObservationValue = { kind: 'unknown', reason: JUDGED_WORKSPACE_CHANGED }

  it.each([
    ['is all that is missing', PASS, START_ITERATION],
    ['is missing beside a failed constraint', FAIL, { kind: 'pause', reason: 'no-progress' }],
    [
      'is missing beside an unmeasurable constraint',
      UNKNOWN,
      { kind: 'pause', reason: 'measurement-unavailable' }
    ]
  ])('decides what follows when it %s', (_, constraint, action) => {
    const w = world(complete, { constraints: [smoke] })
      .iterate('tree:0')
      .observe({ ...allPass, docs: FAIL, smoke: PASS })
    for (const input of ['tree:1', 'tree:2', 'tree:3']) {
      const values = { ...allPass, docs: unjudged, smoke: constraint }
      w.iterate(input).observe(values).observe(values)
    }
    expect(w.decide().action).toMatchObject(action)
  })
})

describe('approved requirements', () => {
  // the shape a requirement store hands over; no plugin or watcher is involved
  const snapshot = {
    version: 1 as const,
    objectiveId: 'objective-7',
    revision: 3,
    required: [
      { id: 'REQ-1', digest: 'sha256:aaa' },
      { id: 'REQ-2', digest: 'sha256:bbb' }
    ]
  }
  const mapped: LoopObjective = {
    kind: 'complete',
    requirements: snapshot,
    signals: [
      {
        id: 'login',
        required: true,
        runWhen: 'every-iteration',
        probe: command('login'),
        requirementIds: ['REQ-1']
      },
      {
        id: 'logout',
        required: true,
        runWhen: 'every-iteration',
        probe: command('logout'),
        requirementIds: ['REQ-2']
      }
    ]
  }

  it.each([
    ['missing behavior', FAIL, 'failed'],
    ['unavailable evidence', UNKNOWN, 'unavailable']
  ])('names the requirement with %s although the worker claims success', (_, value, status) => {
    const { action, explanation } = world(mapped)
      .iterate('tree:1', { markers: [DONE_CLAIM] })
      .observe({ login: PASS, logout: value })
      .observe({ logout: value })
      .decide()
    expect(action).toMatchObject(START_ITERATION)
    expect(explanation.requirementRevision).toBe(3)
    expect(explanation.unmet).toContainEqual(
      expect.objectContaining({ kind: 'requirement', id: 'REQ-2', status })
    )
    expect(explanation.unmet).not.toContainEqual(expect.objectContaining({ id: 'REQ-1' }))
  })

  it('keeps history and re-proves only the reworded requirement after a revision', () => {
    const w = world(mapped).iterate('tree:1').observe({ login: PASS, logout: PASS })
    w.revise({
      ...w.state.adaptive,
      objective: {
        ...mapped,
        requirements: {
          ...snapshot,
          revision: 4,
          required: [snapshot.required[0], { id: 'REQ-2', digest: 'sha256:ccc' }]
        }
      }
    })
    expect(w.state.observations).toHaveLength(2)
    expect(w.decide()).toMatchObject({
      action: { kind: 'observe', signals: ['logout'] },
      explanation: { objectiveRevision: 2, requirementRevision: 4 }
    })
    w.observe({ logout: PASS })
    expect(w.decide().action).toEqual({ kind: 'complete' })
  })
})

describe('Improve objectives', () => {
  const baselined = (options?: Parameters<typeof world>[1]) =>
    world(improve, options)
      .observe({ metric: ms(100) })
      .observe({ metric: ms(102) })

  it('records a baseline before any work', () => {
    const w = world(improve)
    expect(w.decide().action).toMatchObject({ kind: 'observe', reason: 'baseline' })
    w.observe({ metric: ms(100) })
    expect(w.decide().action).toMatchObject({ kind: 'observe', reason: 'baseline' })
    w.observe({ metric: ms(102) })
    expect(w.decide()).toMatchObject({
      action: START_ITERATION,
      explanation: { baseline: { value: 101, unit: 'ms', readings: 2 } }
    })
  })

  it.each([
    ['a gain with no files changed', 'tree:0', [80, 82], 'progress', 81],
    ['many edits without a gain', 'tree:1', [99], 'no-material-change', 101],
    ['a change under the minimum', 'tree:1', [95], 'no-material-change', 101],
    ['a noisy result that did not repeat', 'tree:1', [70, 101], 'no-material-change', 101],
    ['a regression', 'tree:1', [130, 131], 'regression', 101]
  ])('judges %s', (_, input, readings, progress, best) => {
    const w = baselined().iterate(input)
    for (const reading of readings) {
      expect(w.decide().action).toMatchObject({ kind: 'observe' })
      w.observe({ metric: ms(reading) })
    }
    expect(w.decide()).toMatchObject({
      action: START_ITERATION,
      explanation: { progress, best: { value: best }, baseline: { value: 101 } }
    })
  })

  it('reaches the target only once the readings agree and the constraints hold', () => {
    const w = world(improve, { constraints: [smoke] })
      .observe({ metric: ms(100), smoke: PASS })
      .observe({ metric: ms(100) })
      .iterate('tree:1')
      .observe({ metric: ms(40), smoke: FAIL })
    expect(w.decide().action).toMatchObject({ kind: 'observe', reason: 'confirm' })
    w.observe({ metric: ms(41) })
    expect(w.decide()).toMatchObject({
      action: START_ITERATION,
      explanation: { unmet: [{ kind: 'constraint', id: 'smoke', status: 'failed' }] }
    })
    w.iterate('tree:2')
      .observe({ metric: ms(42), smoke: PASS })
      .observe({ metric: ms(40) })
    expect(w.decide().action).toEqual({ kind: 'complete' })
  })

  it('does not count a missing reading as zero', () => {
    const w = baselined()
      .iterate('tree:1')
      .observe({ metric: UNKNOWN })
      .observe({ metric: UNKNOWN })
    expect(w.decide()).toMatchObject({
      action: START_ITERATION,
      explanation: { progress: 'unknown', current: null, best: { value: 101 } }
    })
  })

  it('says why it could not measure when there is no target to report on', () => {
    const w = world({ kind: 'improve', metric: latency, direction: 'decrease', minimumChange: 10 })
      .observe({ metric: UNKNOWN })
      .observe({ metric: UNKNOWN })
    expect(w.decide().action).toEqual({
      kind: 'pause',
      reason: 'measurement-unavailable',
      detail: expect.stringContaining('the command did not finish')
    })
  })

  it('ends with a best effort that keeps the unmet target visible', () => {
    const w = baselined()
    for (const input of ['tree:1', 'tree:2', 'tree:3']) {
      w.iterate(input).observe({ metric: ms(99) })
    }
    const stalled = w.decide()
    expect(stalled).toMatchObject({
      action: { kind: 'pause', reason: 'no-progress' },
      explanation: { outcome: 'best-effort', unmet: [{ kind: 'target', status: 'failed' }] }
    })
    expect(stalled.explanation.detail).toContain('target 50 ms')
    w.state.loop = { caps: { maxIterations: 3 }, noProgress: false }
    expect(w.decide()).toMatchObject({
      action: { kind: 'pause', reason: 'cap-iterations', detail: stalled.explanation.detail },
      explanation: { outcome: 'capped', unmet: [{ kind: 'target' }] }
    })
  })

  it('verifies the last iteration before a cap can end the loop', () => {
    const w = baselined({ loop: { caps: { maxIterations: 1 } } }).iterate('tree:1')
    expect(w.decide().action).toMatchObject({ kind: 'observe' })
    w.observe({ metric: ms(45) }).observe({ metric: ms(44) })
    expect(w.decide().action).toEqual({ kind: 'complete' })
  })
})

describe('Improve goals with trade-offs', () => {
  const s = (value: number): ObservationValue => ({ kind: 'reading', value, unit: 's' })
  const trading = (limit?: number): LoopObjective => ({
    ...improve,
    tradeoffs: {
      metrics: [
        {
          id: 'build',
          label: 'Build time',
          command: 'time build',
          timeoutSeconds: 60,
          unit: 's',
          direction: 'decrease',
          minimumChange: 2,
          ...(limit === undefined ? {} : { limit })
        }
      ]
    }
  })
  const started = (limit?: number) =>
    world(trading(limit))
      .observe({ metric: ms(100), build: s(10) })
      .observe({ metric: ms(100), build: s(10) })
      .iterate('tree:1')

  it('takes every reading a comparison needs, also of a result that only ties', () => {
    const w = started().observe({ metric: ms(99), build: s(9) })
    expect(w.decide().action).toMatchObject({ kind: 'observe', signals: ['metric', 'build'] })
    w.observe({ metric: ms(99), build: s(9) })
    expect(w.decide()).toMatchObject({
      action: START_ITERATION,
      explanation: { progress: 'no-material-change', unmet: [{ kind: 'target' }] }
    })
  })

  it('lets a missed limit block the target and the best result, after one reading', () => {
    const w = started(12)
      .observe({ metric: ms(40), build: s(30) })
      .observe({ metric: ms(40) })
    expect(w.decide()).toMatchObject({
      action: { kind: 'start-iteration' },
      explanation: {
        best: { value: 100 },
        unmet: [{ kind: 'constraint', id: 'build', status: 'failed' }]
      }
    })
    w.iterate('tree:2')
      .observe({ metric: ms(40), build: s(11) })
      .observe({ metric: ms(40), build: s(11) })
    expect(w.decide().action).toEqual({ kind: 'complete' })
  })

  it('never passes a limit on fewer readings than it asks for', () => {
    const w = started(12)
      .observe({ metric: ms(40), build: s(11) })
      .observe({ metric: ms(40), build: UNKNOWN })
      .observe({ build: UNKNOWN })
    expect(w.decide()).toMatchObject({
      action: START_ITERATION,
      explanation: {
        unmet: [
          { kind: 'constraint', id: 'build', status: 'unavailable', detail: '1 of 2 readings' }
        ]
      }
    })
  })

  it('goes on without a trade-off that has no limit and could not be measured', () => {
    const w = started()
      .observe({ metric: ms(40), build: UNKNOWN })
      .observe({ metric: ms(40), build: UNKNOWN })
    expect(w.decide().action).toEqual({ kind: 'complete' })
  })
})

describe('comparing versions the metric cannot tell apart', () => {
  const compared: LoopObjective = {
    kind: 'improve',
    metric: latency,
    direction: 'decrease',
    minimumChange: 10,
    target: 50,
    comparison: {
      rubric: {
        version: 1,
        id: 'brief',
        revision: 1,
        criteria: [
          {
            id: 'clear',
            name: 'Clear',
            role: 'mandatory',
            anchors: [
              { score: 0, observable: 'Unclear' },
              { score: 1, observable: 'Clear' }
            ],
            passAt: 1,
            evidence: ['text']
          }
        ],
        minimumScored: 0
      },
      artifacts: [{ id: 'brief', kind: 'text', path: 'brief.md' }],
      maxSamples: 1,
      pairwise: true
    }
  }
  const against = (input: string) => [`incumbent:${input}`]
  const result = (found: PairwiseOutcome): ObservationValue => ({
    kind: 'comparison',
    result: found
  })
  /** One iteration whose readings are all as good as the baseline's 100 ms. */
  const level = (options?: Parameters<typeof world>[1]) =>
    world(compared, options)
      .observe({ metric: ms(100), smoke: PASS })
      .observe({ metric: ms(100) })
      .iterate('tree:1')
      .observe({ metric: ms(99), smoke: PASS })

  it('asks once the metric shows no change, and names both versions', () => {
    expect(level().decide().action).toEqual({
      kind: 'observe',
      signals: ['comparison'],
      reason: 'compare',
      compare: { incumbent: { iteration: null, input: 'tree:0' }, baseline: 'tree:0' }
    })
  })

  it.each<[string, () => ReturnType<typeof world>, string]>([
    [
      'the metric improved',
      () =>
        level()
          .iterate('tree:2')
          .observe({ metric: ms(80) }),
      'progress'
    ],
    [
      'the metric regressed',
      () =>
        level()
          .iterate('tree:2')
          .observe({ metric: ms(130) }),
      'regression'
    ],
    [
      'a constraint fails',
      () =>
        world(compared, { constraints: [smoke] })
          .observe({ metric: ms(100), smoke: PASS })
          .observe({ metric: ms(100) })
          .iterate('tree:1')
          .observe({ metric: ms(100), smoke: FAIL }),
      'no-material-change'
    ],
    [
      'nothing changed since the best version',
      () =>
        level()
          .iterate('tree:0')
          .observe({ metric: ms(100) }),
      'no-material-change'
    ]
  ])('spends nothing and keeps the measured result when %s', (_name, build, progress) => {
    const w = build()
    const [reading] = w.state.observations.slice(-1)
    // a gain or a loss is confirmed by a second reading first
    w.observe({ metric: reading?.signalId === 'metric' ? reading.value : ms(100) })
    // even a stored preference for this version must not count
    w.observe({ comparison: result('candidate') }, against('tree:0'))
    const { action, explanation } = w.decide()
    expect(action).toMatchObject(START_ITERATION)
    expect(explanation.progress).toBe(progress)
  })

  it.each<[PairwiseOutcome, string]>([
    ['candidate', 'progress'],
    ['incumbent', 'regression'],
    ['tie', 'no-material-change'],
    ['mixed', 'no-material-change'],
    ['inconclusive', 'no-material-change']
  ])('takes %s as %s, and never as a reached target', (found, progress) => {
    const w = level().observe({ comparison: result(found) }, against('tree:0'))
    expect(w.decide()).toMatchObject({
      action: START_ITERATION,
      explanation: {
        progress,
        best: { value: 100 },
        unmet: [{ kind: 'target', status: 'failed' }]
      }
    })
  })

  it('lets a preferred version face the next one, and keeps the best reading as the measure', () => {
    const w = level()
      .observe({ comparison: result('candidate') }, against('tree:0'))
      .iterate('tree:2')
      .observe({ metric: ms(105) })
    expect(w.decide().action).toMatchObject({
      compare: { incumbent: { iteration: { n: 1 }, input: 'tree:1' }, baseline: 'tree:0' }
    })
    w.observe({ comparison: result('candidate') }, against('tree:1'))
      .iterate('tree:3')
      .observe({ metric: ms(112) })
      .observe({ metric: ms(112) })
    // 112 is within 10 of the preferred 105, but not of the best 100
    expect(w.decide().explanation).toMatchObject({ progress: 'regression', best: { value: 100 } })
  })

  it('ignores a result against another version, and gives up on one it cannot get', () => {
    const w = level().observe({ comparison: result('candidate') }, against('tree:9'))
    expect(w.decide().action).toMatchObject({ reason: 'compare' })
    w.observe({ comparison: UNKNOWN }).observe({ comparison: UNKNOWN })
    expect(w.decide()).toMatchObject({
      action: START_ITERATION,
      explanation: { progress: 'no-material-change' }
    })
    expect(w.decide().explanation.detail).toContain('compared with the starting point: not judged')
  })
})

describe('Maintain objectives', () => {
  it('watches while healthy, repairs a confirmed drift, and stops once recovered', () => {
    const w = world(maintain)
    expect(w.decide().action).toMatchObject({ kind: 'observe', reason: 'baseline' })
    w.observe({ metric: ms(80) })
    const sampledAt = w.state.now
    expect(w.decide()).toMatchObject({
      action: { kind: 'wait', reason: 'sampling', until: sampledAt + 15 * MINUTE },
      explanation: { outcome: 'waiting', nextObservationAt: sampledAt + 15 * MINUTE }
    })
    w.wait(15)
    expect(w.decide().action).toMatchObject({ kind: 'observe', reason: 'sample' })
    w.observe({ metric: ms(140) })
    expect(w.decide().action).toMatchObject({ kind: 'observe', reason: 'confirm' })
    w.observe({ metric: ms(150) })
    expect(w.decide()).toMatchObject({
      action: START_ITERATION,
      explanation: { progress: 'regression' }
    })

    w.iterate('tree:1')
    expect(w.decide().action).toMatchObject({ kind: 'observe', reason: 'verify' })
    // inside the healthy bounds but not the tighter recovery bounds
    w.observe({ metric: ms(95) })
    expect(w.decide().action).toMatchObject(START_ITERATION)
    w.iterate('tree:2').observe({ metric: ms(85) })
    expect(w.decide()).toMatchObject({
      action: { kind: 'wait', reason: 'sampling' },
      explanation: { progress: 'progress' }
    })
    w.wait(15)
      .observe({ metric: ms(85) })
      .wait(15)
      .observe({ metric: ms(95) })
    expect(w.decide()).toMatchObject({
      action: { kind: 'wait', reason: 'sampling' },
      explanation: { progress: 'no-material-change', unmet: [] }
    })
  })

  it('ends a healthy watch at its time cap, even with no repairs left', () => {
    const w = world(maintain, { loop: { caps: { maxIterations: 1, maxActiveMinutes: 60 } } })
      .iterate('tree:1')
      .observe({ metric: ms(80) })
    expect(w.decide().action).toMatchObject({ kind: 'wait', reason: 'sampling' })
    const state = {
      state: 'running' as const,
      iterationsCompleted: 1,
      activeMs: 60 * MINUTE,
      costUsd: null,
      consecutiveCrashesThisIteration: 0,
      maxIterationsGranted: null,
      lastIterationEndedAt: null,
      nextWallClockTickAt: null
    }
    expect(w.decide({ state }).action).toMatchObject({ kind: 'pause', reason: 'cap-time' })
  })

  it('does not repair for one noisy sample', () => {
    const w = world(maintain)
      .observe({ metric: ms(80) })
      .observe({ metric: ms(140) })
      .observe({ metric: ms(82) })
    expect(w.decide().action).toMatchObject({ kind: 'wait', reason: 'sampling' })
  })

  it('counts a failed constraint as drift even when the metric is healthy', () => {
    const w = world(maintain, { constraints: [smoke] })
      .observe({ metric: ms(80), smoke: FAIL })
      .observe({ metric: ms(80), smoke: FAIL })
    expect(w.decide().action).toMatchObject(START_ITERATION)
  })

  it('stops watching blind rather than calling silence healthy', () => {
    const w = world(maintain).observe({ metric: ms(80) })
    for (let sample = 0; sample < 3; sample += 1) {
      w.wait(15).observe({ metric: UNKNOWN })
    }
    expect(w.decide().action).toMatchObject({ kind: 'pause', reason: 'measurement-unavailable' })
  })

  it('ends a repair that does not help as a best effort', () => {
    const w = world(maintain)
      .observe({ metric: ms(140) })
      .observe({ metric: ms(140) })
    for (const input of ['tree:1', 'tree:2', 'tree:3']) {
      expect(w.decide().action).toMatchObject(START_ITERATION)
      w.iterate(input).observe({ metric: ms(139) })
    }
    expect(w.decide()).toMatchObject({
      action: { kind: 'pause', reason: 'no-progress' },
      explanation: { outcome: 'best-effort', unmet: [{ kind: 'target', status: 'failed' }] }
    })
  })
})

describe('host rules for every objective', () => {
  const proven = [
    ['complete', () => world(complete), allPass],
    [
      'improve',
      () =>
        world(improve)
          .observe({ metric: ms(100) })
          .observe({ metric: ms(100) }),
      { metric: ms(40) }
    ],
    ['maintain', () => world(maintain), { metric: ms(80) }]
  ] as const

  it.each(proven)(
    '%s: a protected-path hit blocks a passing result until reviewed',
    (_, make, good) => {
      const w = make()
        .iterate('tree:1', { protectedPathHits: ['.env'] })
        .observe(good)
        .observe(good)
      const blocked = { action: { kind: 'pause', reason: 'protected-path', detail: '.env' } }
      expect(w.decide()).toMatchObject(blocked)
      // the process died before it could pause
      expect(w.decide({ latest: null })).toMatchObject(blocked)
      w.state.context = { ...w.state.context, reviewedHitsThrough: 1 }
      expect(w.decide({ latest: null }).action.kind).not.toBe('pause')
    }
  )

  it('repeats an interrupted attempt before accepting, so its files are checked first', () => {
    const w = world(complete, { loop: { protectedPaths: ['.env'] } })
      .iterate('tree:1')
      .iterate('tree:2', { endReason: 'interrupted' })
      .observe(allPass)
    expect(w.decide({ latest: null }).action).toMatchObject(START_ITERATION)
    w.state.loop = {}
    expect(w.decide({ latest: null }).action).toEqual({ kind: 'complete' })
  })

  it.each(proven)(
    '%s: a stop, a question and an approval come before the evidence',
    (_, make, good) => {
      const w = make().iterate('tree:1').observe(good).observe(good)
      const hold = {
        userPaused: false,
        stopRequested: null,
        awaitingApproval: false,
        connection: 'live' as const,
        userTyping: false
      }
      expect(w.decide({ hold: { ...hold, stopRequested: 'after-iteration' } })).toMatchObject({
        action: { kind: 'pause', reason: 'user', detail: 'stop-requested' },
        explanation: { outcome: 'stopped' }
      })
      const last = w.state.history.at(-1)
      if (last) {
        last.markers = [{ kind: 'decide', text: 'which database?' }, DONE_CLAIM]
      }
      expect(w.decide().action).toMatchObject({ kind: 'pause', reason: 'agent-decide' })
    }
  )

  it('asks before the next iteration when told to', () => {
    const w = world(complete, { loop: { askBeforeNext: true } })
      .iterate('tree:1')
      .observe({ tests: FAIL, docs: PASS, style: PASS })
    expect(w.decide().action).toMatchObject({ kind: 'pause', reason: 'ask-before-next' })
  })
})

describe('queue-item evidence', () => {
  const queueLoop: Partial<LoopConfig> = { promptSource: { kind: 'queue', repeatQueue: false } }
  const item = (
    id: string,
    position: number,
    state: 'pending' | 'in-flight' | 'done',
    claim = 0
  ) => ({
    id,
    position,
    state,
    claim
  })

  it('proves each item on its own and never with the evidence of another', () => {
    const w = world(complete, { loop: queueLoop })
    expect(
      w.decide({ queue: [item('a', 0, 'pending'), item('b', 1, 'pending')] }).action
    ).toMatchObject({ kind: 'start-iteration', promptSource: { queueItemId: 'a' } })
    w.claim('item:a#1').iterate('tree:1').observe(allPass)
    expect(
      w.decide({ queue: [item('a', 0, 'in-flight', 1), item('b', 1, 'pending')] }).action
    ).toEqual({ kind: 'finish-item', queueItemId: 'a' })
    // b is on the very workspace state that proved a
    const onB = [item('a', 0, 'done', 1), item('b', 1, 'in-flight', 1)]
    expect(w.decide({ queue: onB })).toMatchObject({
      action: { kind: 'start-iteration', promptSource: { queueItemId: 'b' } },
      explanation: { scope: 'item:b#1', evidence: [] }
    })
    // nor does a later pass over a repeated queue inherit the first one's
    expect(w.decide({ queue: [item('a', 0, 'in-flight', 2)] }).action).toMatchObject({
      kind: 'start-iteration'
    })
    expect(w.decide({ queue: [item('a', 0, 'done', 1)] })).toMatchObject({
      action: { kind: 'complete' },
      explanation: { outcome: 'succeeded' }
    })
  })

  it('does not call a queue proven when an item was finished before it had an objective', () => {
    const w = world(complete, { loop: queueLoop }).claim('item:b#1').iterate('tree:1')
    w.observe(allPass)
    expect(w.decide({ queue: [item('a', 0, 'done', 1), item('b', 1, 'done', 1)] })).toMatchObject({
      action: { kind: 'pause', reason: 'queue-exhausted' },
      explanation: { outcome: 'best-effort' }
    })
  })

  it('takes the next item before measuring its baseline', () => {
    const w = world(improve, { loop: queueLoop })
    expect(w.decide({ queue: [item('a', 0, 'pending')] }).action).toEqual({
      kind: 'observe',
      signals: ['metric'],
      reason: 'baseline',
      claim: { queueItemId: 'a' }
    })
  })

  it('keeps whole-loop evidence across items when the loop is the scope', () => {
    const w = world(complete).iterate('tree:1').observe(allPass)
    w.state.loop = queueLoop
    expect(w.decide({ queue: [item('a', 0, 'done', 1), item('b', 1, 'pending')] }).action).toEqual({
      kind: 'complete'
    })
    w.observe({ tests: FAIL })
    expect(w.decide({ queue: [item('a', 0, 'done', 1)] })).toMatchObject({
      action: { kind: 'pause', reason: 'queue-exhausted' },
      explanation: { outcome: 'best-effort', unmet: [{ id: 'tests' }] }
    })
  })
})
