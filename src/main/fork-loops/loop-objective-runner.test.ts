import { afterEach, describe, expect, it } from 'vitest'
import { HANDOFF_SCENARIO } from '../../packages/plugin-sdk/handoff-fixtures'
import { decideAdaptive } from '../../shared/fork-loops/adaptive-decision'
import { decisionInputFromBasis } from '../../shared/fork-loops/adaptive-decision-record'
import type { AdaptiveLoopConfig, LoopObjective } from '../../shared/fork-loops/adaptive-objective'
import type { CheckOutcome, LoopConfig } from '../../shared/fork-loops/loop-types'
import {
  closeHarnessDatabases,
  createHarness,
  FAIL,
  PASS,
  type Harness
} from './loop-driver.test-support'
import { readHistory } from './loop-decision-input'

afterEach(closeHarnessDatabases)

const adaptive = (
  objective: LoopObjective,
  overrides: Partial<AdaptiveLoopConfig> = {}
): AdaptiveLoopConfig => ({ version: 1, evidenceScope: 'loop', objective, ...overrides })

const complete: LoopObjective = {
  kind: 'complete',
  signals: [
    {
      id: 'tests',
      label: 'Unit tests',
      required: true,
      runWhen: 'every-iteration',
      probe: { kind: 'command', command: 'pnpm test', timeoutSeconds: 60 }
    }
  ]
}
const latency = { command: 'bench', timeoutSeconds: 60, unit: 'ms' }

const reading = (value: number): CheckOutcome => ({ ...PASS, stdoutTail: `${value}\n` })

function adaptiveConfig(config: AdaptiveLoopConfig, rest: Partial<LoopConfig> = {}) {
  return { done: {}, adaptive: config, ...rest }
}

function decisions(h: Harness) {
  return h.store.listDecisions('loop-1')
}

/** Claude asks for permission in the loop's pane until the returned time; each read takes `readMs`. */
function askPermission(h: Harness, openMs: number, readMs = 0): number {
  const answeredAt = h.state.clock + openMs
  Object.assign(h.runtime, {
    getAgentStatusRowsForPane: () => {
      h.state.clock += readMs
      return h.state.clock < answeredAt
        ? [{ state: 'waiting', agentType: 'claude', interactivePrompt: 'Allow Bash?' }]
        : []
    }
  })
  return answeredAt
}

/** Decides every stored decision again from the database alone. */
function replay(h: Harness) {
  const history = readHistory({ store: h.store }, 'loop-1')
  const observations = h.store.listObservations('loop-1')
  return decisions(h).map(({ basis }) => {
    const config = basis.loop.adaptive
    if (!config) {
      throw new Error('a decision was filed for a Standard loop')
    }
    return decideAdaptive(decisionInputFromBasis(basis, history, observations), config).explanation
  })
}

describe('adaptive loops on the host', () => {
  it('leaves settings older builds cannot parse out of its saved decisions', async () => {
    const h = createHarness({
      checks: [PASS],
      config: adaptiveConfig(adaptive(complete), {
        checkpoints: { version: 1, explorationIterations: 2, recovery: 'ask' },
        handoff: { version: 1, policy: 'clean' },
        referee: { version: 1, mode: 'advise' }
      })
    })
    await h.run()
    const [decision] = decisions(h)
    expect(decision?.basis.loop).toHaveProperty('adaptive')
    for (const key of ['checkpoints', 'handoff', 'referee']) {
      expect(decision?.basis.loop).not.toHaveProperty(key)
    }
  })

  it('improves a metric without a changed file and finishes at the target', async () => {
    const h = createHarness({
      config: adaptiveConfig(
        adaptive({
          kind: 'improve',
          metric: latency,
          direction: 'decrease',
          minimumChange: 5,
          target: 50
        })
      ),
      tree: () => 'same',
      diffFiles: [],
      checks: [100, 100, 70, 70, 48, 47].map(reading)
    })
    await h.run()

    expect(h.row().state).toBe('completed')
    expect(h.prompts).toHaveLength(2)
    expect(h.prompts[1]?.prompt).toContain(
      'Baseline 100 ms, best 70 ms, latest 70 ms, target 50 ms'
    )
    expect(
      h.store.listObservations('loop-1').map(({ iteration, input }) => [iteration?.n, input])
    ).toEqual([undefined, undefined, 1, 1, 2, 2].map((n) => [n, 'tree:same']))
    expect(decisions(h).at(-1)?.explanation).toMatchObject({
      outcome: 'succeeded',
      baseline: { value: 100 },
      best: { value: 47.5 }
    })
  })

  it('keeps an item in flight until its own evidence passes, then starts the next unproven', async () => {
    const h = createHarness({
      config: adaptiveConfig(adaptive(complete, { evidenceScope: 'queue-item' }), {
        promptSource: { kind: 'queue', repeatQueue: false }
      }),
      queue: ['first item', 'second item'],
      tree: () => 'same',
      checks: [FAIL, PASS, FAIL, PASS]
    })
    await h.run()

    expect(h.row().state).toBe('completed')
    expect(h.prompts.map(({ prompt }) => prompt.includes('first item'))).toEqual([
      true,
      true,
      false,
      false
    ])
    expect(h.prompts[1]?.prompt).toContain('Not passing yet: Unit tests')
    expect(h.prompts[1]?.prompt).toContain('expected 2 got 3')
    expect(h.prompts[2]?.prompt).not.toContain('Not passing yet')
    const claims = h.store.listIterations('loop-1').map(({ queueClaim }) => queueClaim)
    expect(new Set(claims).size).toBe(2)
    expect(h.store.listObservations('loop-1').map(({ scope }) => scope)).toEqual(claims)
    expect(h.store.listQueue('loop-1').map(({ state }) => state)).toEqual(['done', 'done'])
  })

  it.each([
    ['git', '.env'],
    ['folder', 'protected paths unverified']
  ] as const)(
    'does not accept a passing check in a %s workspace with a protected path at risk',
    async (workspace, detail) => {
      const h = createHarness({
        workspace,
        config: adaptiveConfig(adaptive(complete), { protectedPaths: ['.env'] }),
        tree: () => 'same',
        diffFiles: ['.env']
      })
      await h.run()
      expect(h.row()).toMatchObject({ state: 'paused', pauseReason: 'protected-path' })
      expect(h.row().pauseDetail).toContain(detail)
      expect(decisions(h).at(-1)?.explanation.outcome).toBe('paused')
    }
  )

  it.each(['crashed', 'interrupted'] as const)(
    'checks a repeated iteration against what its %s attempt touched',
    async (endReason) => {
      let tree = 'clean'
      const config = adaptiveConfig(adaptive(complete), { protectedPaths: ['.env'] })
      const start = (database?: Harness['database']) => {
        const h = createHarness({ config, tree: () => tree, ...(database ? { database } : {}) })
        h.tools.diffTrees.mockImplementation(async (before, after) => ({
          added: 0,
          removed: 0,
          files: before.treeId === 'clean' && after.treeId !== 'clean' ? ['.env'] : []
        }))
        return h
      }
      let h = start()
      h.steps.push(() => {
        tree = 'touched .env'
        if (endReason === 'interrupted') {
          void h.driver.shutdown()
        }
        return { kind: 'crashed', exitCode: 1 }
      })
      await h.run()
      if (endReason === 'interrupted') {
        // what the service does with an open row when the app starts again
        h.store.updateIteration('loop-1', 1, 0, { endedAt: h.state.clock, endReason })
        h = start(h.database)
        await h.run()
      }
      expect(h.store.listIterations('loop-1').map((row) => row.endReason)).toEqual([
        endReason,
        'settled'
      ])
      expect(h.row()).toMatchObject({ pauseReason: 'protected-path', pauseDetail: '.env' })
    }
  )

  it('completes in a folder workspace, where every iteration is taken to have changed something', async () => {
    const h = createHarness({
      workspace: 'folder',
      config: adaptiveConfig(adaptive(complete)),
      checks: [FAIL, PASS]
    })
    await h.run()
    expect(h.row().state).toBe('completed')
    const inputs = h.store.listObservations('loop-1').map(({ input }) => input)
    expect(new Set(inputs).size).toBe(2)
  })

  it('proves nothing when the workspace moves under the check', async () => {
    const h = createHarness({
      config: adaptiveConfig(adaptive(complete), { caps: { maxIterations: 1 } })
    })
    await h.run()

    expect(h.row()).toMatchObject({ state: 'paused', pauseReason: 'cap-iterations' })
    expect(h.row().pauseDetail).toContain(
      'the workspace changed while it was being checked: src/app.ts'
    )
    expect(h.store.listObservations('loop-1').map(({ value }) => value.kind)).toEqual([
      'unknown',
      'unknown'
    ])
  })

  it.each([
    ['a command that cannot start', { ...FAIL, exitCode: 127 }],
    ['a command that timed out', { ...FAIL, exitCode: null, timedOut: true }],
    ['a host that did not run it', { ...FAIL, ran: false, exitCode: null, error: 'no host' }]
  ])('reports %s as unavailable rather than failed', async (_, outcome) => {
    const h = createHarness({
      config: adaptiveConfig(adaptive(complete), { caps: { maxIterations: 1 } }),
      tree: () => 'same',
      checks: [outcome, outcome]
    })
    await h.run()
    expect(decisions(h).at(-1)?.explanation.unmet).toMatchObject([
      { id: 'tests', status: 'unavailable' }
    ])
  })

  it('samples a healthy system without prompting, repairs a drift, and watches again', async () => {
    const samples = [80, 81, 150, 151, 85, 84]
    const h = createHarness({
      config: adaptiveConfig(
        adaptive({
          kind: 'maintain',
          metric: latency,
          healthy: { max: 100 },
          sampleEveryMinutes: 15,
          recovery: { consecutiveSamples: 2 }
        })
      ),
      tree: () => 'same',
      checks: samples.map(reading)
    })
    const promptsAtSample: number[] = []
    const measure = h.tools.runCheck.getMockImplementation()
    h.tools.runCheck.mockImplementation(async (...args) => {
      promptsAtSample.push(h.prompts.length)
      if (promptsAtSample.length === samples.length) {
        h.driver.requestStop('after-iteration')
      }
      return measure ? measure(...args) : PASS
    })
    await h.run()

    expect(promptsAtSample).toEqual([0, 0, 0, 0, 1, 1])
    expect(h.row().state).toBe('stopped')
    const taken = h.store.listObservations('loop-1').map(({ at }) => at)
    expect((taken[1] ?? 0) - (taken[0] ?? 0)).toBe(15 * 60_000)
  })

  it('checks and continues in the same session once the agent has its permission', async () => {
    const h = createHarness({
      config: adaptiveConfig(adaptive(complete), { sessionPolicy: 'continue' }),
      tree: () => 'same',
      checks: [FAIL, PASS]
    })
    let answeredAt = 0
    h.steps.push(() => {
      answeredAt = askPermission(h, 50)
      return { kind: 'settled', settledAt: h.state.clock }
    })
    await h.run()

    expect(h.store.listObservations('loop-1')[0]?.at).toBe(answeredAt)
    expect(h.store.listIterations('loop-1')[1]?.startedAt).toBe(answeredAt)
    expect(h.prompts.map(({ handle }) => handle)).toEqual(['term-0', 'term-0'])
    expect(h.notifications).toEqual([
      { event: 'needs-you', detail: 'interactive-prompt' },
      { event: 'completed' }
    ])
  })

  it('asks for the user once while a watch keeps sampling beside an open dialog', async () => {
    const h = createHarness({
      config: adaptiveConfig(
        adaptive({
          kind: 'maintain',
          metric: latency,
          healthy: { max: 100 },
          sampleEveryMinutes: 15,
          recovery: { consecutiveSamples: 2 }
        }),
        { sessionPolicy: 'continue' }
      ),
      tree: () => 'same'
    })
    const statesAtSample: string[] = []
    h.tools.runCheck.mockImplementation(async () => {
      statesAtSample.push(h.row().state)
      if (statesAtSample.length === 2) {
        askPermission(h, 40 * 60_000, 60_000)
      }
      return reading(150)
    })
    h.steps.push(() => {
      h.driver.requestStop('after-iteration')
      return { kind: 'settled', settledAt: h.state.clock }
    })
    await h.run()

    expect(statesAtSample).toEqual(['running', 'running', 'needs-you', 'needs-you'])
    expect(h.prompts.map(({ handle }) => handle)).toEqual(['term-0'])
    expect(h.notifications).toEqual([{ event: 'needs-you', detail: 'interactive-prompt' }])
  })

  it('drops a measuring round that a stop cut short', async () => {
    const h = createHarness({ config: adaptiveConfig(adaptive(complete)), tree: () => 'same' })
    h.tools.runCheck.mockImplementation(async () => {
      h.driver.requestStop('now')
      return PASS
    })
    await h.run()
    expect(h.row().state).toBe('stopped')
    expect(h.store.listObservations('loop-1')).toEqual([])
  })

  it('accepts what a person finished while a loop whose prompt was never sent was held', async () => {
    const [required] = HANDOFF_SCENARIO.resources
    let tree = 'broken'
    let granted = true
    const h = createHarness({
      config: adaptiveConfig(adaptive(complete), {
        protectedPaths: ['secrets'],
        handoff: { version: 1, policy: 'clean', resources: required ? [required.ref] : [] }
      }),
      tree: () => tree,
      checks: [FAIL, PASS, PASS]
    })
    h.deps.handoffs.readResource = async () => (granted ? (required?.found ?? null) : null)
    h.steps.push(({ sentAt }) => {
      granted = false
      return { kind: 'settled', settledAt: sentAt }
    })
    await h.run()
    expect(h.row().pauseReason).toBe('handoff')
    tree = 'fixed by hand'
    granted = true
    h.store.updateLoop('loop-1', { state: 'running', pauseReason: null })
    h.driver.resume()
    await h.driver.whenIdle()

    expect(h.row().state).toBe('completed')
    expect(h.prompts).toHaveLength(1)
    expect(replay(h).at(-1)).toEqual(decisions(h).at(-1)?.explanation)
  })

  it('accepts what a person finished after no terminal took the prompt', async () => {
    let tree = 'broken'
    const h = createHarness({
      config: adaptiveConfig(adaptive(complete), { protectedPaths: ['secrets'] }),
      tree: () => tree,
      checks: [FAIL, PASS, PASS]
    })
    h.steps.push(({ sentAt }) => {
      h.runtime.sendTerminalAgentPrompt.mockRejectedValue(new Error('terminal_not_writable'))
      return { kind: 'settled', settledAt: sentAt }
    })
    await h.run()
    expect(h.row().pauseReason).toBe('crashed')
    tree = 'fixed by hand'
    h.store.updateLoop('loop-1', { state: 'running', pauseReason: null })
    h.driver.resume()
    await h.driver.whenIdle()

    expect(h.row().state).toBe('completed')
  })

  it('pauses on a prompt that may have reached the agent, and can explain that after a restart', async () => {
    const h = createHarness({ config: adaptiveConfig(adaptive(complete)), checks: [PASS] })
    h.runtime.sendTerminalAgentPrompt.mockImplementationOnce(async (_handle, _prompt, options) => {
      await options.beforeWrite?.('pty')
      throw new Error('terminal_handle_stale')
    })
    await h.run()

    expect(h.runtime.sendTerminalAgentPrompt).toHaveBeenCalledTimes(1)
    expect(h.row()).toMatchObject({ state: 'paused', pauseReason: 'unverifiable' })
    expect(decisions(h).at(-1)).toMatchObject({
      explanation: { outcome: 'paused', reason: 'unverifiable' },
      basis: { latest: { settlement: 'unconfirmed' } }
    })
    expect(replay(h)).toEqual(decisions(h).map(({ explanation }) => explanation))
  })

  it.each([
    ['queue-item', 'wrap-up', 'in-flight', ['first', 'first', 'second']],
    ['queue-item', 'measurement', 'in-flight', ['first', 'second']],
    ['loop', 'wrap-up', 'in-flight', ['first', 'second']],
    ['loop', 'measurement', 'done', ['second']]
  ] as const)(
    'with %s evidence, quitting during the %s leaves the item %s for the resumed loop',
    async (evidenceScope, moment, itemState, resumedWith) => {
      const config = adaptiveConfig(adaptive(complete, { evidenceScope }), {
        promptSource: { kind: 'queue', repeatQueue: false }
      })
      const before = createHarness({ config, queue: ['first', 'second'], tree: () => 'same' })
      if (moment === 'wrap-up') {
        before.runtime.readTerminal.mockImplementation(async () => {
          void before.driver.shutdown()
          return { tail: [] }
        })
      } else {
        before.tools.runCheck.mockImplementation(async () => {
          void before.driver.shutdown()
          return PASS
        })
      }
      await before.run()
      const queueStates = () => before.store.listQueue('loop-1').map(({ state }) => state)
      expect(queueStates()).toEqual([itemState, 'pending'])

      for (const { n, attempt, endedAt } of before.store.listIterations('loop-1')) {
        if (endedAt === null) {
          // what the service does with an open row when the app starts again
          before.store.updateIteration('loop-1', n, attempt, {
            endedAt: before.state.clock,
            endReason: 'interrupted'
          })
        }
      }
      const after = createHarness({
        config,
        database: before.database,
        tree: () => 'same',
        checks: [FAIL, PASS, PASS]
      })
      await after.run()
      expect(after.row().state).toBe('completed')
      expect(after.prompts.map(({ prompt }) => prompt.split('\n').at(-1))).toEqual(resumedWith)
      expect(queueStates()).toEqual(['done', 'done'])
    }
  )

  it('reproduces every stored decision after a restart, and measures a changed workspace again', async () => {
    let tree = 'one'
    const config = adaptiveConfig(adaptive(complete), { caps: { maxIterations: 2 } })
    const before = createHarness({ config, tree: () => tree, checks: [FAIL, PASS] })
    // the process dies once the second iteration is proven but before the loop concludes
    before.tools.runCheck.mockImplementation(async () => {
      if (before.prompts.length === 1) {
        return FAIL
      }
      void before.driver.shutdown()
      return PASS
    })
    await before.run()
    expect(before.row().state).toBe('running')

    tree = 'edited while closed'
    const after = createHarness({
      config,
      tree: () => tree,
      database: before.database,
      checks: [FAIL]
    })
    const stored = decisions(after).map(({ explanation }) => explanation)
    expect(stored.length).toBeGreaterThan(2)
    expect(replay(after)).toEqual(stored)

    await after.run()
    expect(after.prompts).toEqual([])
    expect(after.row()).toMatchObject({ state: 'paused', pauseReason: 'cap-iterations' })
    expect(after.store.listObservations('loop-1').at(-1)).toMatchObject({
      input: 'tree:edited while closed',
      value: { kind: 'fail' }
    })
    expect(replay(after)).toEqual(decisions(after).map(({ explanation }) => explanation))
  })
})
