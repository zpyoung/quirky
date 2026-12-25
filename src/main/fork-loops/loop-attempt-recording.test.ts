import { afterEach, describe, expect, it, vi } from 'vitest'
import { attemptActionKey } from '../../packages/plugin-sdk/attempt-history'
import { toAttemptHistory } from '../../shared/fork-loops/loop-attempt'
import { TWO_AGENTS } from './loop-agent-plan.test-support'
import { createLoopAgentServices } from './loop-agent-services'
import { changeBasisOf } from './loop-agent-standing'
import { LoopAttemptStore } from './loop-attempt-store'
import { adaptiveLoop, scriptTurns, TESTS_PASS } from './loop-budget.test-support'
import { improve, tradingOff } from './loop-checkpoint.test-support'
import { closeHarnessDatabases, createHarness, FAIL, PASS } from './loop-driver.test-support'

afterEach(closeHarnessDatabases)

const settled = (lastAssistantMessage: string) => ({
  kind: 'settled' as const,
  settledAt: 0,
  lastAssistantMessage
})

describe('what an adaptive loop files about its attempts', () => {
  it('keeps what the agent claimed apart from what the host verified', async () => {
    const h = createHarness({
      paid: true,
      config: adaptiveLoop(),
      tree: () => 'same',
      checks: [FAIL, PASS]
    })
    scriptTurns(h, [
      {
        costUsd: 0.2,
        ending: settled(
          'All tests pass now.\nLOOP_APPROACH: clear the cache\nLOOP_HYPOTHESIS: the cache is stale\napi_key=abcdef123456'
        )
      },
      {
        costUsd: 0.3,
        ending: settled('LOOP_APPROACH: use token=hunter2secret')
      }
    ])
    await h.run()

    const { attempts } = h.attempts.report(h.row())
    expect(attempts).toMatchObject([
      {
        disposition: 'unchanged',
        claimed: { approach: 'clear the cache', hypothesis: 'the cache is stale' },
        verified: { observations: [{ id: 'tests', source: 'check', outcome: 'failed' }] },
        cost: { micros: 200_000, quality: 'estimated' },
        actionTaken: 'started another attempt'
      },
      {
        disposition: 'advanced',
        verified: { observations: [{ outcome: 'passed' }] },
        cost: { micros: 300_000 },
        actionTaken: 'completed the loop'
      }
    ])
    const stored = JSON.stringify(
      h.database.connection().prepare('SELECT attempt_json FROM loop_attempts').all()
    )
    expect(stored).not.toContain('abcdef123456')
    expect(stored).not.toContain('hunter2secret')
  })

  it('asks for a claim but never repeats an earlier one to a fresh worker', async () => {
    const h = createHarness({
      paid: true,
      config: adaptiveLoop({ sessionPolicy: 'fresh' }),
      tree: () => 'same',
      checks: [FAIL, PASS]
    })
    h.steps.push(settled('LOOP_APPROACH: clear the cache\nLOOP_HYPOTHESIS: the cache is stale'))
    await h.run()

    expect(h.prompts).toHaveLength(2)
    expect(h.prompts[0]?.prompt).toContain('LOOP_HYPOTHESIS')
    expect(h.prompts[1]?.prompt).not.toContain('clear the cache')
    expect(h.prompts[1]?.prompt).not.toContain('the cache is stale')
  })

  it('reports stagnation without acting on it', async () => {
    const h = createHarness({
      paid: true,
      config: adaptiveLoop({ caps: { maxIterations: 5 } }),
      tree: () => 'same',
      checks: Array(5).fill(FAIL)
    })
    await h.run()

    const { attempts, findings } = h.attempts.report(h.row())
    expect(attempts).toHaveLength(5)
    expect(findings.map(({ signal }) => signal)).toContain('stagnation')
    expect(h.row().pauseReason).toBe('cap-iterations')
  })

  it('stops paying for one approach that keeps gaining nothing, unless told to go on', async () => {
    const run = async (noProgress: boolean) => {
      const h = createHarness({
        paid: true,
        config: adaptiveLoop({ noProgress, caps: { maxIterations: 6 } }),
        tree: () => 'same',
        checks: Array(6).fill(FAIL)
      })
      // one name in two Unicode forms is still one approach
      const forms = ['NFC', 'NFD', 'NFC', 'NFD', 'NFC', 'NFD']
      h.steps.push(
        ...forms.map((form) => settled('LOOP_APPROACH: clear the résumé cache'.normalize(form)))
      )
      await h.run()
      return h
    }
    const stopped = await run(true)
    expect(stopped.row()).toMatchObject({
      pauseReason: 'no-progress',
      pauseDetail: 'low-value-retries'
    })
    expect(stopped.prompts).toHaveLength(3)
    expect((await run(false)).row().pauseReason).toBe('cap-iterations')
  })

  it('does not hold what came before a step against the attempts after it', async () => {
    const h = createHarness({
      paid: true,
      config: adaptiveLoop({ noProgress: true, agents: TWO_AGENTS, caps: { maxIterations: 6 } }),
      tree: () => 'same',
      checks: Array(6).fill(FAIL)
    })
    h.deps.agentServices = createLoopAgentServices({
      database: h.database,
      loops: h.store,
      attempts: new LoopAttemptStore(h.database),
      recorder: h.attempts,
      ledger: h.ledger,
      sources: {
        detectInstalled: async () => [],
        settings: () => ({}),
        readUsageLimit: () => null,
        acceptsOpenCodeModel: async () => false
      }
    })
    h.deps.agentServices.agents.record(
      'loop-1',
      {
        ...changeBasisOf(h.row(), []),
        afterN: 1,
        step: 'new-approach',
        toMember: 'main',
        trigger: { kind: 'low-value', attempts: [], signals: [], approaches: [] },
        skipped: []
      },
      'done'
    )
    h.steps.push(...Array(6).fill(settled('LOOP_APPROACH: clear the cache')))
    await h.run()
    expect(h.row().pauseDetail).toBe('low-value-retries')
    expect(h.prompts).toHaveLength(4)
  })
})

const score = (value: number) => ({ ...PASS, stdoutTail: `${value}\n` })

describe('an improving loop judges an attempt the way it decides', () => {
  const metric = { command: 'score', timeoutSeconds: 60, unit: 'ms' }
  const goal = { kind: 'improve', direction: 'decrease', minimumChange: 5 } as const

  it('never holds an attempt against a version that broke a constraint', async () => {
    const h = createHarness({
      paid: true,
      config: adaptiveLoop({
        adaptive: {
          ...improve,
          constraints: [
            {
              id: 'valid',
              label: 'Valid output',
              probe: { kind: 'command', command: 'valid', timeoutSeconds: 60 }
            }
          ]
        },
        caps: { maxIterations: 3 }
      }),
      tree: () => 'same',
      checks: [score(100), PASS, score(70), FAIL, score(80), PASS, score(80), PASS]
    })
    await h.run()

    expect(h.store.listDecisions('loop-1').at(-1)?.explanation.best?.value).toBe(80)
    const { attempts } = h.attempts.report(h.row())
    expect(
      attempts.map(({ disposition, verified }) => [disposition, verified.delta?.value])
    ).toEqual([
      ['unchanged', -30],
      ['advanced', -20],
      ['unchanged', 0]
    ])
  })

  it('calls it a gain only when every reading agrees', async () => {
    const h = createHarness({
      paid: true,
      config: adaptiveLoop({
        adaptive: {
          version: 1,
          evidenceScope: 'loop',
          objective: { ...goal, metric: { ...metric, confirmReadings: 3 } }
        },
        caps: { maxIterations: 1 }
      }),
      tree: () => 'same',
      checks: [100, 100, 100, 94, 94, 99].map(score)
    })
    await h.run()

    expect(h.store.listDecisions('loop-1').at(-1)?.explanation).toMatchObject({
      progress: 'no-material-change',
      best: { value: 100 }
    })
    expect(h.attempts.report(h.row()).attempts).toMatchObject([
      { disposition: 'unchanged', verified: { measurement: { value: 94 } } }
    ])
  })
})

it('counts the attempt that met every required signal, whatever an optional one did', async () => {
  const signal = (id: string, required: boolean) => ({
    id,
    label: id,
    required,
    runWhen: 'every-iteration' as const,
    probe: { kind: 'command' as const, command: id, timeoutSeconds: 60 }
  })
  const h = createHarness({
    paid: true,
    config: adaptiveLoop({
      adaptive: {
        version: 1,
        evidenceScope: 'loop',
        objective: { kind: 'complete', signals: [signal('tests', true), signal('lint', false)] }
      }
    }),
    tree: () => 'same',
    checks: [FAIL, PASS, PASS, FAIL]
  })
  await h.run()

  expect(h.row().state).toBe('completed')
  expect(h.attempts.report(h.row()).attempts.map(({ disposition }) => disposition)).toEqual([
    'unchanged',
    'advanced'
  ])
})

describe('a watch judges a repair by the sample that checked it', () => {
  const watch = (healthy: number, recovered: number, caps: { maxIterations: number }) =>
    adaptiveLoop({
      adaptive: {
        version: 1,
        evidenceScope: 'loop',
        objective: {
          kind: 'maintain',
          metric: { command: 'score', timeoutSeconds: 60, unit: 'ms' },
          healthy: { max: healthy },
          sampleEveryMinutes: 1,
          recovery: { bounds: { max: recovered }, consecutiveSamples: 1 }
        }
      },
      noProgress: true,
      caps
    })

  it('keeps a repair that worked when the metric drifts again later', async () => {
    const h = createHarness({
      paid: true,
      config: watch(100, 100, { maxIterations: 4 }),
      tree: () => 'same',
      checks: [...Array.from({ length: 4 }, () => [500, 500, 50]).flat(), 500, 500].map(score)
    })
    h.steps.push(...Array(4).fill(settled('LOOP_APPROACH: restart the cache')))
    await h.run()

    expect(h.row().pauseReason).toBe('cap-iterations')
    expect(h.attempts.report(h.row()).attempts.map(({ disposition }) => disposition)).toEqual(
      Array(4).fill('advanced')
    )
  })

  it('does not pass a repair that misses the recovery bounds', async () => {
    const h = createHarness({
      paid: true,
      config: watch(100, 60, { maxIterations: 1 }),
      tree: () => 'same',
      checks: [500, 500, 90].map(score)
    })
    await h.run()

    expect(h.store.listDecisions('loop-1').at(-1)?.explanation.unmet).toMatchObject([
      { id: 'metric', status: 'failed' }
    ])
    expect(h.attempts.report(h.row()).attempts).toMatchObject([
      { disposition: 'unchanged', verified: { observations: [{ outcome: 'failed' }] } }
    ])
  })
})

it("leaves a critic's review out of what an attempt achieved", async () => {
  const h = createHarness({
    paid: true,
    config: adaptiveLoop(),
    tree: () => 'same',
    checks: [PASS]
  })
  await h.run()
  const [before] = h.attempts.report(h.row()).attempts
  const [passed] = h.store.listObservations('loop-1')
  if (!passed) {
    throw new Error('no check ran')
  }
  h.store.recordObservations('loop-1', [
    { ...passed, signalId: '#critic', value: { kind: 'fail' }, reliability: 'judged' }
  ])
  h.attempts.recordVerification(h.row())
  expect(before?.disposition).toBe('advanced')
  expect(h.attempts.report(h.row()).attempts).toEqual([before])
})

it('verifies an attempt whose host stopped right after measuring it', async () => {
  const options = {
    paid: true,
    config: adaptiveLoop({ adaptive: improve, caps: { maxIterations: 2 } }),
    tree: () => 'same'
  }
  const h = createHarness({ ...options, checks: [score(100), score(70)] })
  // the first call finds no attempt yet
  vi.spyOn(h.attempts, 'recordVerification')
    .mockImplementationOnce(() => undefined)
    .mockImplementationOnce(() => {
      throw new Error('killed')
    })
  await h.run()
  expect(h.prompts).toHaveLength(1)

  const next = createHarness({ ...options, database: h.database, checks: [score(90)] })
  next.store.updateLoop('loop-1', { state: 'running', pauseReason: null, pauseDetail: null })
  await next.run()
  const { attempts } = next.attempts.report(next.row())
  expect(attempts.map(({ disposition }) => disposition)).toEqual(['advanced', 'regressed'])
})

it('judges a trade-off by its own limit and its worst reading, never by the target', async () => {
  const score = (value: number) => ({ ...PASS, stdoutTail: `${value}\n` })
  const seen = async (limit: number | undefined, readings: [number, number]) => {
    const adaptive = tradingOff({ target: 5 }, limit === undefined ? {} : { limit })
    const [first, second] = readings
    const h = createHarness({
      paid: true,
      config: adaptiveLoop({ adaptive, caps: { maxIterations: 1 } }),
      tree: () => 'same',
      checks: [1, 10, 1, 10, 2, first, 2, second].map(score)
    })
    await h.run()
    const [attempt] = h.attempts.report(h.row()).attempts
    return attempt?.verified.observations.find(({ id }) => id === 'time')
  }
  expect(await seen(undefined, [9, 9])).toMatchObject({ source: 'measure', outcome: 'unknown' })
  expect(await seen(20, [9, 9])).toMatchObject({ source: 'constraint', outcome: 'passed' })
  expect(await seen(20, [30, 9])).toMatchObject({ outcome: 'failed', summary: '30 s' })
})

describe('what an attempt started from', () => {
  /** An adaptive loop over a workspace whose tree the test names. */
  function namedTrees(rest: Parameters<typeof adaptiveLoop>[0] = {}) {
    const workspace = { tree: 'start' }
    const h = createHarness({
      paid: true,
      config: adaptiveLoop(rest),
      tree: () => workspace.tree,
      checks: Array(8).fill(FAIL)
    })
    const leaves = (tree: string) => {
      h.steps.push(() => {
        workspace.tree = tree
        return settled('')
      })
    }
    const goOn = async (patch: Parameters<typeof h.store.updateLoop>[1]) => {
      h.store.updateLoop('loop-1', { state: 'running', pauseReason: null, ...patch })
      h.driver.resume()
      await h.driver.whenIdle()
    }
    return { h, workspace, leaves, goOn }
  }

  it('sees a worker go back and forth between two states', async () => {
    const { h, leaves } = namedTrees({ caps: { maxIterations: 3 } })
    leaves('a')
    leaves('b')
    leaves('a')
    await h.run()

    const { attempts, findings } = h.attempts.report(h.row())
    expect(attempts.map(({ input }) => input)).toMatchObject([
      { identity: 'tree:start', parentCheckpoint: 'start' },
      { identity: 'tree:start', parentCheckpoint: 'a' },
      { identity: 'tree:start', parentCheckpoint: 'b' }
    ])
    expect(findings).toContainEqual(
      expect.objectContaining({
        signal: 'alternation',
        confidence: 'high',
        missingEvidence: []
      })
    )
  })

  it('tells one command run on changed inputs from the same command run again', async () => {
    const { h, workspace, leaves, goOn } = namedTrees({ caps: { maxIterations: 2 } })
    leaves('a')
    leaves('a')
    await h.run()
    workspace.tree = 'edited'
    await goOn({ config: { ...h.row().config, caps: { maxIterations: 3 } } })

    const { attempts } = h.attempts.report(h.row())
    const { events } = toAttemptHistory(attempts, { droppedAttempts: 0, ending: 'running' })
    const [first, second, third] = events.map(attemptActionKey)
    expect(first).toBeTruthy()
    expect(second).toBe(first)
    expect(third).toBeTruthy()
    expect(third).not.toBe(first)
  })

  it('says nothing about the input when a crash hid who changed the files', async () => {
    const { h, workspace } = namedTrees({ caps: { maxIterations: 1 } })
    h.steps.push(() => {
      workspace.tree = 'half-done'
      return { kind: 'crashed', exitCode: 1 }
    })
    await h.run()

    const { attempts } = h.attempts.report(h.row())
    expect(attempts).toMatchObject([
      { disposition: 'crashed', input: { parentCheckpoint: 'start' } },
      { attempt: 1, input: { identity: null, parentCheckpoint: 'half-done' } }
    ])
  })

  it('reports work that keeps leaving the scope the owner declared', async () => {
    const { h, leaves, goOn } = namedTrees({ protectedPaths: ['src/**'] })
    leaves('a')
    leaves('b')
    leaves('c')
    await h.run()
    await goOn({ reviewedHitsThrough: 1 })
    await goOn({ reviewedHitsThrough: 2 })

    const { attempts, findings } = h.attempts.report(h.row())
    expect(attempts.map(({ verified }) => verified.inScope)).toEqual([false, false, false])
    expect(findings.map(({ signal }) => signal)).toContain('objective-drift')
  })

  it('files an iteration that ended after its loop got an objective', async () => {
    const h = createHarness({ paid: true, tree: () => 'same', checks: [FAIL, FAIL] })
    h.steps.push(() => {
      h.store.updateLoop('loop-1', {
        config: { ...h.row().config, done: {}, adaptive: TESTS_PASS, caps: { maxIterations: 1 } }
      })
      return settled('LOOP_APPROACH: clear the cache')
    })
    await h.run()

    const { attempts } = h.attempts.report(h.row())
    expect(attempts).toMatchObject([
      {
        n: 1,
        claimed: { approach: 'clear the cache' },
        verified: { observations: [{ outcome: 'failed' }] },
        time: { activeMsUnknown: true },
        cost: { micros: null, quality: 'unavailable' },
        actionTaken: 'paused: cap-iterations'
      }
    ])
  })
})
