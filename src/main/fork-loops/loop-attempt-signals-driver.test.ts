import { afterEach, describe, expect, it } from 'vitest'
import type { AdaptiveLoopConfig } from '../../shared/fork-loops/adaptive-objective'
import type { LoopAttempt } from '../../shared/fork-loops/loop-attempt'
import { LOOP_ATTEMPT_ACTION } from '../../shared/fork-loops/loop-attempt-action'
import type { CheckOutcome, LoopConfig } from '../../shared/fork-loops/loop-types'
import { adaptiveLoop, TESTS_PASS } from './loop-budget.test-support'
import {
  createCheckpointHarness,
  createWorkspace,
  improve,
  removeCheckpointDirectories
} from './loop-checkpoint.test-support'
import { closeHarnessDatabases, createHarness, FAIL, PASS } from './loop-driver.test-support'
import { createPlannedLoop } from './loop-planned-driver.test-support'
import { createRaceWorld, FILES, LOOP, scores, scoring } from './loop-race.test-support'
import { PERSON, serve } from './loop-racing-service.test-support'

afterEach(() => {
  closeHarnessDatabases()
  removeCheckpointDirectories()
})

const measured = (value: number): CheckOutcome => ({ ...PASS, stdoutTail: `${value}\n` })

const unreadable: CheckOutcome = { ...PASS, stdoutTail: '' }

type Turn = { tree?: string; says?: string }

/** A loop whose turns leave the named trees; `checks` starts with what was there before them. */
function working(turns: Turn[], checks: CheckOutcome[], config: Partial<LoopConfig> = {}) {
  const workspace = { tree: 'start' }
  const h = createHarness({
    paid: true,
    tree: () => workspace.tree,
    checks,
    config: adaptiveLoop({
      adaptive: improve,
      caps: { maxIterations: turns.length },
      ...config
    })
  })
  for (const { tree, says = '' } of turns) {
    h.steps.push(() => {
      workspace.tree = tree ?? workspace.tree
      h.state.clock += 1000
      return { kind: 'settled', settledAt: h.state.clock, lastAssistantMessage: says }
    })
  }
  return h
}

const trees = (count: number, says?: string): Turn[] =>
  Array.from({ length: count }, (_, index) => ({ tree: `tree-${index + 1}`, says }))

type Run = Pick<ReturnType<typeof createHarness>, 'attempts' | 'row'>
const signals = (h: Run) => h.attempts.report(h.row()).findings.map(({ signal }) => signal)
const actions = (attempts: readonly LoopAttempt[]) => attempts.map(({ actionTaken }) => actionTaken)

describe('signs that a loop is stuck, from real attempts', () => {
  it.each<[string, () => ReturnType<typeof createHarness>]>([
    ['regression', () => working(trees(2), [100, 70, 90].map(measured))],
    ['diminishing-returns', () => working(trees(4), [210, 200, 100, 60, 40].map(measured))],
    [
      'fixation',
      () =>
        working(trees(4, 'LOOP_APPROACH: retry the request'), Array(5).fill(FAIL), {
          adaptive: TESTS_PASS
        })
    ]
  ])('shows %s', async (signal, start) => {
    const h = start()
    await h.run()
    expect(h.row().pauseReason).toBe('cap-iterations')
    expect(signals(h)).toContain(signal)
  })

  it('sees an approach come back in other files', async () => {
    const h = working(
      ['cache the reply', 'batch the calls', 'Cache the reply!'].map((approach, index) => ({
        tree: `tree-${index}`,
        says: `LOOP_APPROACH: ${approach}`
      })),
      [100, 100, 101, 99].map(measured)
    )
    await h.run()
    expect(h.attempts.report(h.row()).findings).toContainEqual(
      expect.objectContaining({
        signal: 'alternation',
        evidence: expect.objectContaining({ basis: 'claimed-approach' })
      })
    )
  })
})

describe('what is no sign that a loop is stuck', () => {
  it('one turn that only looks into the problem', async () => {
    const h = working(
      [{ tree: 'a' }, { says: 'LOOP_HYPOTHESIS: the parser runs twice' }, { tree: 'b' }],
      [100, 70, 70, 50].map(measured)
    )
    await h.run()
    expect(h.attempts.report(h.row()).attempts).toHaveLength(3)
    expect(signals(h)).toEqual([])
  })

  it('a number that could not be read', async () => {
    const h = working(trees(3), [measured(100), ...Array.from({ length: 9 }, () => unreadable)])
    await h.run()
    expect(h.attempts.report(h.row()).attempts.map(({ disposition }) => disposition)).toContain(
      'unverified'
    )
    expect(signals(h)).toEqual([])
  })

  it('a wait for the usage limit', async () => {
    const h = working(trees(2), Array(3).fill(FAIL), {
      adaptive: TESTS_PASS,
      resumeAtLimitReset: true
    })
    const resetsAt = h.state.clock + 3_600_000
    Object.assign(h.tools, {
      readUsageLimit: () =>
        h.prompts.length === 1 && h.state.clock < resetsAt ? { provider: 'claude', resetsAt } : null
    })
    await h.run()
    expect(h.state.clock).toBeGreaterThan(resetsAt)
    expect(actions(h.attempts.report(h.row()).attempts)).toEqual([
      LOOP_ATTEMPT_ACTION.continued,
      'paused: cap-iterations'
    ])
    expect(signals(h)).toEqual([])
  })

  it('samples of a watch that stay healthy', async () => {
    const watch: AdaptiveLoopConfig = {
      version: 1,
      evidenceScope: 'loop',
      objective: {
        kind: 'maintain',
        metric: { command: 'score', timeoutSeconds: 60, unit: 'ms' },
        healthy: { max: 100 },
        sampleEveryMinutes: 1,
        recovery: { consecutiveSamples: 1 }
      }
    }
    const healthy = Array.from({ length: 8 }, () => measured(50))
    const h = working(
      trees(2),
      [500, 500, 50].map(measured).concat(healthy, [500, 500, 50].map(measured)),
      {
        adaptive: watch
      }
    )
    await h.run()
    expect(h.attempts.report(h.row()).attempts.map(({ disposition }) => disposition)).toEqual([
      'advanced',
      'advanced'
    ])
    expect(signals(h)).toEqual([])
  })
})

describe('what the host did after an attempt', () => {
  const planned = () => createPlannedLoop({ config: { caps: { maxIterations: 13 } } })

  it('names each step of an agent plan once it was taken', async () => {
    const h = planned()
    await h.run()
    const taken = h.services.agents.changes('loop-1').map(({ afterN }) => afterN)
    const { attempts } = h.attempts.report(h.row())
    expect(actions(attempts.filter(({ n }) => taken.includes(n)))).toEqual([
      LOOP_ATTEMPT_ACTION.freshSession,
      LOOP_ATTEMPT_ACTION.newApproach,
      LOOP_ATTEMPT_ACTION.agentChanged
    ])
  })

  it('claims no change of an agent that did not start', async () => {
    const h = planned()
    const launch = h.runtime.launchAgentTerminal.getMockImplementation()
    h.runtime.launchAgentTerminal.mockImplementation(async () => {
      if (h.services.agents.open('loop-1') || !launch) {
        throw new Error('no terminal')
      }
      return launch()
    })
    await h.run()
    expect(h.services.agents.changes('loop-1').map(({ state }) => state)).toContain('failed')
    const said = actions(h.attempts.report(h.row()).attempts)
    expect(said).toContain(LOOP_ATTEMPT_ACTION.newApproach)
    expect(said).not.toContain(LOOP_ATTEMPT_ACTION.agentChanged)
    expect(said).not.toContain(LOOP_ATTEMPT_ACTION.freshSession)
  })

  it('says that it went back to an earlier result', async () => {
    const workspace = createWorkspace('git', { 'score.txt': '100\n', 'valid.txt': 'yes\n' })
    const h = createCheckpointHarness({
      workspace,
      paid: true,
      policy: { recovery: 'automatic', explorationIterations: 0 },
      work: [70, 90, 60].map((score) => () => workspace.write('score.txt', `${score}\n`))
    })
    await h.run()
    expect(actions(h.attempts.report(h.row()).attempts)).toEqual([
      LOOP_ATTEMPT_ACTION.continued,
      LOOP_ATTEMPT_ACTION.wentBack,
      'paused: cap-iterations'
    ])
  })

  it('says that it raced several attempts, also when nothing beat its files', async () => {
    const world = createRaceWorld({
      files: FILES,
      scripts: [scores(98), scores(120)],
      race: { onStall: true },
      config: { adaptive: scoring, noProgress: true }
    })
    const h = serve(world)
    for (const n of [1, 2, 3]) {
      h.steps.push(() => {
        world.workspace.write('src/app.ts', `try ${n}\n`)
        return { kind: 'settled', settledAt: h.evidence.now() }
      })
    }
    await h.service.resume(LOOP, {}, PERSON)
    await h.until(() => h.row().state === 'paused')
    expect(h.latestRace()?.state).toBe('kept')
    expect(actions(h.attempts.report(h.row()).attempts).at(-1)).toBe(LOOP_ATTEMPT_ACTION.raced)
  })
})
