import { afterEach, describe, expect, it } from 'vitest'
import { assessProgress, type ProgressInput } from '../../packages/plugin-sdk/referee'
import type { AdaptiveLoopConfig } from '../../shared/fork-loops/adaptive-objective'
import type { LoopRefereeMode } from '../../shared/fork-loops/loop-referee'
import type { LoopConfig } from '../../shared/fork-loops/loop-types'
import {
  createCheckpointHarness,
  createWorkspace,
  removeCheckpointDirectories,
  tradingOff
} from './loop-checkpoint.test-support'
import { closeHarnessDatabases, type Harness } from './loop-driver.test-support'
import { createRaceWorld, LOOP, passing, scoring } from './loop-race.test-support'
import { PERSON, serve } from './loop-racing-service.test-support'

afterEach(() => {
  closeHarnessDatabases()
  removeCheckpointDirectories()
})

type Files = Record<string, string>

const START: Files = {
  'score.txt': '100',
  'time.txt': '60',
  'valid.txt': 'yes',
  'a.txt': 'no',
  'b.txt': 'no',
  'c.txt': 'no',
  'd.txt': 'no'
}
const judgedBy = (mode: LoopRefereeMode): Partial<LoopConfig> => ({
  sessionPolicy: 'continue',
  handoff: { version: 1, policy: 'adaptive' },
  referee: { version: 1, mode }
})

/** What the referee is told of each attempt, every time it is asked. */
function listenIn(h: Pick<Harness, 'deps'>): string[][] {
  const seen: string[][] = []
  if (h.deps.referee) {
    h.deps.referee.provider = async ({ input }: { input: ProgressInput }) => {
      seen.push(input.attempts.map(({ progress }) => progress))
      return { recommendation: assessProgress(input), costUsd: 0 }
    }
  }
  return seen
}

const verdictsOf = (h: Pick<Harness, 'attempts' | 'deps' | 'row'>, seen: string[][]) => ({
  history: h.attempts.report(h.row()).attempts.map(({ disposition }) => disposition),
  referee: seen.at(-1),
  handoffs: h.deps.handoffs.records.list(LOOP).map(({ manifest }) => manifest.policy.reason)
})

describe('an attempt whose files a race replaced', () => {
  const tradeoffs = tradingOff({
    metric: { label: 'Quality', command: 'cat score.txt', timeoutSeconds: 60, unit: '%' }
  })

  it.each<{
    goal: string
    adaptive: AdaptiveLoopConfig
    raced: Files
    /** What the iterations before and after the race wrote, and one more. */
    work: [Files, Files, Files]
    expected: ReturnType<typeof verdictsOf>
  }>([
    {
      goal: 'a number to improve',
      adaptive: scoring,
      raced: { 'score.txt': '60' },
      work: [{ 'x.txt': '1' }, { 'score.txt': '40' }, { 'x.txt': '3' }],
      expected: {
        history: ['unchanged', 'advanced', 'unchanged'],
        referee: ['none', 'gain'],
        handoffs: ['first_attempt', 'no_progress', 'making_progress']
      }
    },
    {
      goal: 'checks to pass, and the next attempt adds one',
      adaptive: passing('a.txt', 'b.txt', 'c.txt', 'd.txt'),
      raced: { 'a.txt': 'yes', 'b.txt': 'yes' },
      work: [{ 'x.txt': '1' }, { 'c.txt': 'yes' }, { 'x.txt': '3' }],
      expected: {
        history: ['unchanged', 'advanced', 'unchanged'],
        referee: ['none', 'gain'],
        handoffs: ['first_attempt', 'making_progress', 'making_progress']
      }
    },
    {
      goal: 'checks to pass, and the next attempt breaks one',
      adaptive: passing('a.txt', 'b.txt', 'c.txt', 'd.txt'),
      raced: { 'a.txt': 'yes', 'b.txt': 'yes' },
      work: [{ 'x.txt': '1' }, { 'a.txt': 'no' }, { 'x.txt': '3' }],
      expected: {
        history: ['unchanged', 'regressed', 'unchanged'],
        referee: ['none', 'worse'],
        handoffs: ['first_attempt', 'making_progress', 'no_progress']
      }
    },
    {
      goal: 'numbers to trade off',
      adaptive: tradeoffs,
      raced: { 'score.txt': '130', 'time.txt': '50' },
      work: [{ 'score.txt': '90' }, { 'score.txt': '120' }, { 'x.txt': '3' }],
      expected: {
        history: ['regressed', 'regressed', 'regressed'],
        referee: ['worse', 'worse'],
        handoffs: ['first_attempt', 'no_progress', 'no_progress']
      }
    }
  ])('is not credited with its result: $goal', async ({ adaptive, raced, work, expected }) => {
    const world = createRaceWorld({
      files: START,
      scripts: [
        ({ write }) => Object.entries(raced).forEach(([path, text]) => write(path, text)),
        ({ write }) => write('x.txt', 'something else')
      ],
      config: {
        adaptive,
        askBeforeNext: true,
        checkpoints: { version: 1, explorationIterations: 100, recovery: 'ask' },
        ...judgedBy('advise')
      }
    })
    const h = serve(world)
    const seen = listenIn(h)
    h.steps.push(
      ...work.map((files) => () => {
        Object.entries(files).forEach(([path, text]) => world.workspace.write(path, text))
        return { kind: 'settled' as const, settledAt: h.evidence.now() }
      })
    )
    await h.workOnce()
    await h.ask()
    await h.until(() => h.latestRace()?.state === 'applied' && h.row().state === 'paused')
    for (const prompts of [2, 3]) {
      await h.service.resume(LOOP, {}, PERSON)
      await h.until(() => h.row().state === 'paused' && h.prompts.length === prompts)
    }
    expect(verdictsOf(h, seen)).toEqual(expected)
  })
})

describe('an attempt whose files a restore replaced', () => {
  it.each<[LoopRefereeMode, string[]]>([
    ['advise', ['making_progress', 'no_progress', 'no_progress']],
    ['act', ['recommended', 'recommended', 'recommended']]
  ])('stays worse, and is gone back on once: %s', async (mode, handoffs) => {
    const workspace = createWorkspace('git', START)
    const scores = ['50', '80', '90', '95']
    const h = createCheckpointHarness({
      workspace,
      paid: true,
      policy: { explorationIterations: 1, recovery: 'automatic' },
      work: scores.map((score) => () => workspace.write('score.txt', score)),
      // each check takes a moment, so what is measured after the restore is later than it
      measure: () => {
        h.state.clock += 10
      },
      config: { noProgress: false, ...judgedBy(mode) }
    })
    const seen = listenIn(h)
    await h.run()

    expect(h.recording.store.listRestores(LOOP)).toMatchObject([
      { state: 'applied', trigger: 'automatic', iteration: { n: 3 } }
    ])
    expect(verdictsOf(h, seen)).toEqual({
      history: ['advanced', 'regressed', 'regressed', 'regressed'],
      referee: ['gain', 'worse', 'worse'],
      handoffs: ['first_attempt', ...handoffs]
    })
  })
})
