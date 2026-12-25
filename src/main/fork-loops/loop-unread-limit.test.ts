import { afterEach, describe, expect, it } from 'vitest'
import { assessProgress, type ProgressInput } from '../../packages/plugin-sdk/referee'
import type {
  AdaptiveLoopConfig,
  CompleteObjective,
  ImproveObjective
} from '../../shared/fork-loops/adaptive-objective'
import type { LoopRefereeMode } from '../../shared/fork-loops/loop-referee'
import type { CheckOutcome } from '../../shared/fork-loops/loop-types'
import {
  closeHarnessDatabases,
  createHarness,
  FAIL,
  PASS,
  type Harness
} from './loop-driver.test-support'

afterEach(closeHarnessDatabases)

const UNREAD: CheckOutcome = { ...FAIL, ran: false, pass: false, exitCode: null, timedOut: true }
const reads = (value: number): CheckOutcome => ({ ...PASS, stdoutTail: String(value) })
const probe = (command: string) => ({ kind: 'command' as const, command, timeoutSeconds: 60 })

const lowerScore: ImproveObjective = {
  kind: 'improve',
  metric: { command: 'score', timeoutSeconds: 60, unit: 'ms', confirmReadings: 1 },
  direction: 'decrease',
  minimumChange: 5
}
const checksPass = (...ids: string[]): CompleteObjective => ({
  kind: 'complete',
  signals: ids.map((id) => ({
    id,
    required: true,
    runWhen: 'every-iteration' as const,
    probe: probe(id)
  }))
})

type Round = Record<string, CheckOutcome>

/** Runs one iteration per round, after a first round that is measured before any work. */
async function runLoop(
  objective: AdaptiveLoopConfig['objective'],
  rounds: readonly Round[],
  mode: LoopRefereeMode = 'advise'
) {
  const inputs: ProgressInput[] = []
  const h: Harness = createHarness({
    paid: true,
    tree: () => (mode === 'act' ? 'tree-same' : `tree-${h.prompts.length}`),
    config: {
      done: {},
      sessionPolicy: 'continue',
      adaptive: {
        version: 1,
        evidenceScope: 'loop',
        objective,
        constraints: ['smoke', 'lint'].map((id) => ({ id, probe: probe(id) }))
      },
      caps: { maxIterations: rounds.length - 1 },
      handoff: { version: 1, policy: 'adaptive' },
      referee: { version: 1, mode }
    }
  })
  h.tools.runCheck.mockImplementation(
    async ({ done }) => rounds[h.prompts.length]?.[done.check?.command ?? ''] ?? PASS
  )
  if (h.deps.referee) {
    h.deps.referee.provider = async ({ input }) => {
      inputs.push(input)
      return { recommendation: assessProgress(input), costUsd: 0 }
    }
  }
  await h.run()
  return {
    loop: h.row(),
    history: h.attempts.report(h.row()).attempts.map(({ disposition }) => disposition),
    referee: inputs.at(-1)?.attempts.map(({ progress }) => progress),
    handoffs: h.deps.handoffs.records.list('loop-1').map(({ manifest }) => manifest.policy.reason),
    acted: h.deps.referee?.records
      .list('loop-1')
      .flatMap(({ record }) => record.effective?.action ?? [])
  }
}

describe('a loop with a constraint nobody can read', () => {
  it.each([
    ['worse', [120, 130, 140]],
    ['better', [90, 80, 70]],
    ['unchanged', [100, 100, 100]]
  ])('does not judge a number that is %s', async (_name, values) => {
    const { history, referee, handoffs } = await runLoop(lowerScore, [
      { score: reads(100) },
      ...values.map((value) => ({ score: reads(value), smoke: UNREAD }))
    ])
    expect(history).toEqual(['unverified', 'unverified', 'unverified'])
    expect(referee).toEqual(['unknown', 'unknown'])
    expect(handoffs).toEqual(['first_attempt', 'making_progress', 'making_progress'])
  })

  it('does not call a check that starts to pass a gain', async () => {
    const { history, referee, handoffs } = await runLoop(checksPass('a', 'b'), [
      {},
      { a: FAIL, b: FAIL },
      { a: PASS, b: FAIL, smoke: UNREAD },
      { a: PASS, b: FAIL, smoke: UNREAD }
    ])
    expect(history).toEqual(['unchanged', 'unverified', 'unverified'])
    expect(referee).toEqual(['none', 'unknown'])
    expect(handoffs).toEqual(['first_attempt', 'making_progress', 'making_progress'])
  })

  it('does not call it a gain that the constraint can be read at last', async () => {
    const stuck = { a: PASS, b: FAIL }
    const { referee } = await runLoop(checksPass('a', 'b'), [
      {},
      { ...stuck, smoke: UNREAD },
      stuck,
      stuck
    ])
    expect(referee).toEqual(['none', 'none'])
  })
})

it('calls a result worse once it breaks a constraint, as the attempt history does', async () => {
  const stuck = { a: PASS, b: FAIL }
  const { history, referee } = await runLoop(checksPass('a', 'b'), [
    {},
    stuck,
    { ...stuck, smoke: FAIL },
    { ...stuck, smoke: FAIL }
  ])
  expect(history).toEqual(['unchanged', 'regressed', 'unchanged'])
  expect(referee).toEqual(['none', 'worse'])
})

it.each<[string, AdaptiveLoopConfig['objective'], Round[], [string, string, string]]>([
  [
    'does not count a better number that breaks a constraint',
    lowerScore,
    [reads(100), reads(90), reads(80), reads(70)].map((score, n) => ({
      score,
      smoke: n === 0 ? PASS : FAIL
    })),
    ['unchanged', 'none', 'no_progress']
  ],
  [
    'does not count a check that starts to pass once a constraint breaks',
    checksPass('a', 'b'),
    [{}, { a: FAIL, b: FAIL }, { a: PASS, b: FAIL, smoke: FAIL }, {}],
    ['unchanged', 'none', 'no_progress']
  ],
  [
    'counts a constraint that holds again',
    checksPass('a'),
    [{}, { a: FAIL, smoke: FAIL }, { a: FAIL }, {}],
    ['advanced', 'gain', 'making_progress']
  ],
  [
    'does not count a check that only comes back',
    checksPass('a', 'b'),
    [{}, { b: FAIL }, { a: FAIL, b: FAIL }, { b: FAIL }, {}],
    ['unchanged', 'none', 'no_progress']
  ]
])(
  '%s, in the history, the advice and the handoff alike',
  async (_name, objective, rounds, expected) => {
    const { history, referee, handoffs } = await runLoop(objective, rounds)
    const judged = rounds.length - 3
    expect([history[judged], referee?.[judged], handoffs[judged + 1]]).toEqual(expected)
  }
)

it.each([
  ['a constraint fails and another is unread', lowerScore, { smoke: FAIL, lint: UNREAD }],
  ['a check fails and a constraint is unread', checksPass('a'), { a: FAIL, smoke: UNREAD }],
  ['only a constraint fails', checksPass('a'), { a: PASS, smoke: FAIL }]
] satisfies [string, AdaptiveLoopConfig['objective'], Round][])(
  'resets and then asks for help when %s every time',
  async (_name, objective, checks) => {
    const round = { score: reads(100), ...checks }
    const { acted, loop } = await runLoop(
      objective,
      [{ score: reads(100) }, ...Array.from({ length: 8 }, () => round)],
      'act'
    )
    expect(acted).toEqual(['reset', 'escalate'])
    expect(loop).toMatchObject({ pauseReason: 'no-progress', iterationsCompleted: 5 })
  }
)
