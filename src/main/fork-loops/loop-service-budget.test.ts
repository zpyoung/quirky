import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { raceOf } from '../../shared/fork-loops/adaptive-loop.test-fixture'
import type { AdaptiveLoopConfig } from '../../shared/fork-loops/adaptive-objective'
import { adaptiveLoopView } from '../../shared/fork-loops/adaptive-loop-view'
import type { LoopEditPatch, LoopErrorCode, LoopSnapshot } from '../../shared/fork-loops/loop-types'
import { LOOPS_DECISIONS_RUNTIME_CAPABILITY } from '../../shared/fork-loops/capability'
import { loopActionAvailability } from '../../shared/fork-loops/loop-action-availability'
import { sessionReaderOf } from './loop-attempt-spending'
import { createLoopBudgetOperations } from './loop-budget-operations'
import { adaptiveLoop, scriptTurns, TESTS_PASS } from './loop-budget.test-support'
import type { LoopCaller } from './loop-caller'
import { closeHarnessDatabases, createHarness, FAIL, PASS } from './loop-driver.test-support'
import { LoopDatabase } from './loop-database'
import { LoopService } from './loop-service'

afterEach(closeHarnessDatabases)

const DESKTOP: LoopCaller = { kind: 'desktop', paneKey: null, terminalHandle: null }
const OWN_AGENT: LoopCaller = { kind: 'local-cli', paneKey: 'tab-0:leaf-0', terminalHandle: null }
const NAMELESS_CLI: LoopCaller = { kind: 'local-cli', paneKey: null, terminalHandle: null }

type Options = Parameters<typeof createHarness>[0]

function createService(options: Options) {
  const h = createHarness({
    paid: true,
    tree: () => 'same',
    checks: Array(6).fill(FAIL),
    ...options,
    loop: { state: 'paused', pauseReason: 'user', ...options.loop }
  })
  const notify = vi.fn()
  const service = new LoopService({
    store: h.store,
    runtime: h.runtime,
    driverDeps: h.deps,
    notify,
    now: () => h.state.clock
  })
  return { h, service, notify }
}

const refusedWith = (code: LoopErrorCode) => expect.objectContaining({ code })

describe('changing the limits of a loop', () => {
  it('records each limit a person loosens, and none they tighten', async () => {
    const { h, service } = createService({
      config: adaptiveLoop({
        caps: { maxIterations: 5, maxActiveMinutes: 30, maxCostUsd: 5 },
        budget: { required: ['time'], finalChecks: { costUsd: 1 }, maxResets: 1 }
      })
    })
    await service.edit(
      'loop-1',
      {
        caps: { maxIterations: 6, maxCostUsd: 10 },
        budget: { finalChecks: { costUsd: 0.5 }, maxResets: 2 }
      },
      {},
      DESKTOP
    )
    const loosened = [
      'raised the cost limit from $5.00 to $10.00',
      'removed the time limit of 30 minutes',
      'raised the iteration limit from 5 to 6',
      'raised the reset limit from 1 to 2',
      'lowered the cost kept for final checks from $1.00 to $0.50',
      'stopped requiring the time limit while work runs'
    ]
    const events = () => h.ledger.events('loop-1').map(({ detail, by }) => [by, detail])
    expect(events().toReversed()).toEqual(loosened.map((detail) => ['desktop', detail]))

    await service.edit('loop-1', { caps: { maxIterations: 4, maxCostUsd: 2 } }, {}, DESKTOP)
    expect(events()).toHaveLength(loosened.length)
  })

  it('refuses to require a time limit on a host that cannot end a turn', async () => {
    const { h, service } = createService({
      config: adaptiveLoop({ caps: { maxActiveMinutes: 60 } })
    })
    Object.assign(h.runtime, { closeTerminalTab: undefined })
    await expect(
      service.edit('loop-1', { budget: { required: ['time'] } }, {}, DESKTOP)
    ).rejects.toEqual(refusedWith('loop_config_unsupported'))
  })

  it('refuses races on a host that can not run them, and still edits a loop that has them', async () => {
    const race = raceOf(2)
    const plain = createService({ config: adaptiveLoop() })
    await expect(plain.service.edit('loop-1', { race }, {}, DESKTOP)).rejects.toEqual(
      refusedWith('loop_config_unsupported')
    )
    // saved by a newer build
    const { h, service } = createService({ config: adaptiveLoop({ race }) })
    await service.edit('loop-1', { caps: { maxIterations: 5 } }, {}, DESKTOP)
    expect(h.row().config.race).toEqual(race)
    await service.edit('loop-1', { race: null }, {}, DESKTOP)
    expect(h.row().config).not.toHaveProperty('race')
  })

  it('drops the races of a loop made Standard, and counts a race as a raised limit', async () => {
    const { h, service } = createService({ config: adaptiveLoop() })
    h.deps.raceWorker = () => null
    await expect(
      service.edit('loop-1', { race: raceOf(3, { wallMinutes: 10 }) }, {}, DESKTOP)
    ).rejects.toEqual(refusedWith('loop_config_unsupported'))
    await service.edit('loop-1', { race: raceOf(3) }, {}, DESKTOP)
    expect(h.ledger.events('loop-1').at(-1)?.detail).toContain('from 1 to 3')
    await expect(service.edit('loop-1', { race: raceOf(4) }, {}, OWN_AGENT)).rejects.toEqual(
      refusedWith('loop_limit_refused')
    )
    await service.edit('loop-1', { adaptive: null }, {}, DESKTOP)
    expect(h.row().config).not.toHaveProperty('race')
  })

  it('still renames a stored loop whose evaluator it would refuse today, and moves its cap', async () => {
    const evaluated: AdaptiveLoopConfig = {
      version: 1,
      evidenceScope: 'loop',
      objective: {
        kind: 'complete',
        signals: [
          {
            id: 'reads-well',
            label: 'Reads well',
            required: true,
            runWhen: 'every-iteration',
            probe: { kind: 'evaluator', condition: 'it reads well' }
          }
        ]
      }
    }
    const { h, service } = createService({
      config: adaptiveLoop({ adaptive: evaluated, caps: { maxCostUsd: 5 } }),
      loop: { agent: 'codex' }
    })
    await service.edit('loop-1', { name: 'renamed' }, {}, DESKTOP)
    await service.edit('loop-1', { caps: { maxCostUsd: 9 } }, {}, DESKTOP)
    expect(h.row()).toMatchObject({ name: 'renamed', config: { caps: { maxCostUsd: 9 } } })

    const plain = createService({
      config: adaptiveLoop({ caps: { maxCostUsd: 5 } }),
      loop: { agent: 'codex' }
    })
    await expect(
      plain.service.edit('loop-1', { adaptive: evaluated }, {}, DESKTOP)
    ).rejects.toEqual(refusedWith('loop_config_unsupported'))
  })

  it('records iterations added on resume', async () => {
    const { h, service } = createService({ config: adaptiveLoop({ caps: { maxIterations: 1 } }) })
    await service.resume('loop-1', { addIterations: 1 }, DESKTOP)
    await vi.waitFor(() => expect(h.row().pauseReason).toBe('cap-iterations'))

    expect(h.prompts).toHaveLength(2)
    expect(h.ledger.events('loop-1').at(-1)).toMatchObject({
      kind: 'granted',
      by: 'desktop',
      detail: 'raised the iteration limit from 1 to 2'
    })
  })

  it('refuses a change made against settings that have moved', async () => {
    const { h, service } = createService({ config: adaptiveLoop() })
    const { action, config } = h.row().revisions
    await expect(
      service.edit('loop-1', { name: 'Renamed' }, { expectedRevision: config + 1 }, DESKTOP)
    ).rejects.toEqual(refusedWith('loop_changed'))
    await expect(
      service.resume('loop-1', { expectedRevision: action + 1 }, DESKTOP)
    ).rejects.toEqual(refusedWith('loop_changed'))
    expect(h.prompts).toEqual([])
  })

  it('refuses a limit nothing can enforce', async () => {
    const { h, service } = createService({ config: adaptiveLoop({ caps: { maxCostUsd: 5 } }) })
    await expect(
      service.edit('loop-1', { budget: { required: ['cost'] } }, {}, DESKTOP)
    ).rejects.toEqual(refusedWith('loop_config_unsupported'))
    expect(h.row().config.budget).toBeUndefined()
  })

  it('opens the budget of a loop that becomes adaptive with what it had spent', async () => {
    const { service } = createService({
      loop: { iterationsCompleted: 2, activeMs: 120_000, costUsd: 0.5 }
    })
    expect(service.get('loop-1')?.budget).toBeUndefined()
    const adaptive = await service.edit('loop-1', { adaptive: TESTS_PASS, done: {} }, {}, DESKTOP)
    expect(adaptive).toMatchObject({
      activeMs: 120_000,
      costUsd: 0.5,
      budget: {
        iterations: { used: 2 },
        activeMs: { spent: 120_000 },
        costMicros: { spent: 500_000 },
        unmeasured: []
      }
    })
  })
})

describe("a loop's own agent", () => {
  const caps = { maxIterations: 5 }

  it('can lower a limit of a Standard loop but not loosen one', async () => {
    const { h, service } = createService({ config: { caps } })
    await expect(
      service.edit('loop-1', { caps: { maxIterations: 6 } }, {}, OWN_AGENT)
    ).rejects.toEqual(refusedWith('loop_limit_refused'))
    await expect(service.resume('loop-1', { addIterations: 1 }, OWN_AGENT)).rejects.toEqual(
      refusedWith('loop_limit_refused')
    )
    expect(h.row()).toMatchObject({ state: 'paused', config: { caps } })
    await service.edit('loop-1', { caps: { maxIterations: 3 } }, {}, OWN_AGENT)
    expect(h.row().config.caps).toEqual({ maxIterations: 3 })
  })

  it('can change nothing about an adaptive loop', async () => {
    const { h, service } = createService({ config: adaptiveLoop({ caps }) })
    await expect(
      service.edit('loop-1', { caps: { maxIterations: 3 } }, {}, OWN_AGENT)
    ).rejects.toEqual(refusedWith('loop_limit_refused'))
    expect(h.row().config.caps).toEqual(caps)
  })

  it.each(['protected-path', 'user', 'no-progress', 'agent-blocked', 'handoff'] as const)(
    'can not resume an adaptive loop past a %s pause, and a person can',
    async (pauseReason) => {
      const { h, service } = createService({
        config: adaptiveLoop({ caps: { maxIterations: 1 } }),
        loop: { pauseReason }
      })
      await expect(service.resume('loop-1', {}, OWN_AGENT)).rejects.toEqual(
        refusedWith('loop_limit_refused')
      )
      expect(h.row()).toMatchObject({ state: 'paused', pauseReason })
      await expect(service.resume('loop-1', {}, DESKTOP)).resolves.toMatchObject({
        state: 'running'
      })
      await service.shutdown()
    }
  )

  it.each([
    ['a pause', 'pause'],
    ['a stop', 'stop'],
    ['neither', null]
  ] as const)('can not resume after a restart in a turn, with %s asked for', async (...given) => {
    const [, asked] = given
    const first = createService({ config: adaptiveLoop({ caps }) })
    first.h.steps.push(
      ({ signal }) =>
        new Promise((resolve) => {
          signal.addEventListener('abort', () => resolve({ kind: 'aborted' }))
        })
    )
    await first.service.resume('loop-1', {}, DESKTOP)
    await vi.waitFor(() => expect(first.h.observeIteration).toHaveBeenCalled())
    if (asked) {
      await first.service[asked]('loop-1', 'after-iteration')
    }
    await first.service.shutdown()

    const { h, service } = createService({ database: first.h.database })
    expect(service.get('loop-1')?.pauseReason).toBe('interrupted-by-restart')
    await expect(service.resume('loop-1', {}, OWN_AGENT)).rejects.toEqual(
      refusedWith('loop_limit_refused')
    )
    await service.resume('loop-1', {}, DESKTOP)
    expect(h.row().pauseRequested).toBe(false)
    await service.shutdown()
  })

  it('can not give an adaptive loop more queued work, and a person can', async () => {
    const add = { op: 'add', body: 'more' } as const
    const { h, service } = createService({ config: adaptiveLoop({ caps }) })
    await expect(service.queue('loop-1', add, OWN_AGENT)).rejects.toEqual(
      refusedWith('loop_limit_refused')
    )
    expect(h.store.listQueue('loop-1')).toEqual([])
    await expect(service.queue('loop-1', add, DESKTOP)).resolves.toMatchObject({
      queue: [{ body: 'more' }]
    })
  })

  it('still manages the queue of its Standard loop', async () => {
    const { service } = createService({ config: { caps } })
    await expect(
      service.queue('loop-1', { op: 'add', body: 'more' }, OWN_AGENT)
    ).resolves.toMatchObject({ queue: [{ body: 'more' }] })
  })

  it.each<[string, LoopEditPatch]>([
    ['raise a limit', { caps: { maxIterations: 6 } }],
    ['stop it asking before a fresh session', { resetApproval: null }]
  ])('may be behind a nameless CLI call to %s while an iteration runs', async (_name, patch) => {
    const { h, service } = createService({
      config: adaptiveLoop({ caps, resetApproval: 'ask' })
    })
    h.steps.push(
      ({ signal }) =>
        new Promise((resolve) => {
          signal.addEventListener('abort', () => resolve({ kind: 'aborted' }))
        })
    )
    await service.resume('loop-1', {}, DESKTOP)
    await vi.waitFor(() => expect(h.observeIteration).toHaveBeenCalled())
    const before = h.row().config
    await expect(service.edit('loop-1', patch, {}, NAMELESS_CLI)).rejects.toEqual(
      refusedWith('loop_limit_refused')
    )
    expect(h.row().config).toEqual(before)
    await service.edit('loop-1', patch, {}, DESKTOP)
    expect(h.row().config).not.toEqual(before)
    await service.shutdown()
  })
})

it('carries one budget from three failed iterations through a cap and a restart to success', async () => {
  const first = createService({ config: adaptiveLoop({ caps: { maxCostUsd: 3 } }) })
  scriptTurns(
    first.h,
    Array.from({ length: 3 }, () => ({ ms: 60_000, costUsd: 1 }))
  )
  await first.service.resume('loop-1', {}, DESKTOP)
  await vi.waitFor(() =>
    expect(first.h.row()).toMatchObject({ state: 'paused', pauseReason: 'cap-cost' })
  )
  expect(first.h.prompts).toHaveLength(3)
  await first.service.shutdown()

  const { h, service } = createService({ database: first.h.database, checks: [PASS] })
  h.state.clock = first.h.state.clock
  h.state.launches = 10
  scriptTurns(h, [{ ms: 60_000, costUsd: 0.5 }])
  expect(service.get('loop-1')).toMatchObject({
    state: 'paused',
    pauseReason: 'cap-cost',
    budget: { costMicros: { spent: 3_000_000, remaining: 0 }, iterations: { used: 3 } }
  })
  await service.resume('loop-1', {}, DESKTOP)
  await vi.waitFor(() => expect(h.row().state).toBe('paused'))
  expect(h.prompts).toEqual([])

  await service.edit('loop-1', { caps: { maxCostUsd: 5 } }, {}, DESKTOP)
  await service.resume('loop-1', {}, DESKTOP)
  await vi.waitFor(() => expect(h.row().state).toBe('completed'))
  expect(service.get('loop-1')).toMatchObject({
    objective: { decision: { explanation: { outcome: 'succeeded' } } },
    budget: { costMicros: { spent: 3_500_000, held: 0 }, iterations: { used: 4 } }
  })
  expect(h.attempts.report(h.row()).attempts.map(({ disposition }) => disposition)).toEqual([
    'unchanged',
    'unchanged',
    'unchanged',
    'advanced'
  ])
})

it('keeps result and budget readable through an older-host reconnect, with no replay', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'quirky-loop-reconnect-'))
  mkdirSync(join(folder, 'loops'))
  try {
    const first = createService({
      config: adaptiveLoop({ caps: { maxCostUsd: 3 } }),
      database: new LoopDatabase(join(folder, 'loops'))
    })
    scriptTurns(
      first.h,
      Array.from({ length: 3 }, () => ({ ms: 60_000, costUsd: 1 }))
    )
    await first.service.resume('loop-1', {}, DESKTOP)
    await vi.waitFor(() =>
      expect(first.h.row()).toMatchObject({ state: 'paused', pauseReason: 'cap-cost' })
    )
    await first.service.shutdown()

    // reconnect is a new host over a new database on the same folder
    const { h, service } = createService({
      config: adaptiveLoop({ caps: { maxCostUsd: 3 } }),
      database: new LoopDatabase(join(folder, 'loops')),
      checks: [PASS]
    })
    h.state.clock = first.h.state.clock
    h.state.launches = 10
    scriptTurns(h, [{ ms: 60_000, costUsd: 0.5 }])
    const snapshot = service.get('loop-1')
    if (snapshot === null) {
      throw new Error('loop-1 not readable after reconnect')
    }
    expect(snapshot).toMatchObject({
      state: 'paused',
      pauseReason: 'cap-cost',
      budget: { costMicros: { spent: 3_000_000, remaining: 0 }, iterations: { used: 3 } }
    })

    // desktop projection (LoopRail builds this context): lost contact and an older
    // host take no action, and the decision action stays unsupported until the flip
    const decisions = [LOOPS_DECISIONS_RUNTIME_CAPABILITY]
    expect(
      loopActionAvailability('resume', { loop: snapshot, capabilities: decisions, contact: 'lost' })
    ).toEqual({ available: false, reason: 'host-lost' })
    expect(
      loopActionAvailability('resume', { loop: snapshot, capabilities: [], contact: 'live' })
    ).toEqual({ available: false, reason: 'limit-reached' })
    expect(
      loopActionAvailability('approve-decision', {
        loop: snapshot,
        capabilities: [],
        contact: 'live'
      })
    ).toEqual({ available: false, reason: 'host-too-old' })
    expect(
      loopActionAvailability('approve-decision', {
        loop: snapshot,
        capabilities: decisions,
        contact: 'live'
      })
    ).toEqual({ available: true })

    // the CLI gate lives in the CLI project (resume-command); its older-host flip is
    // covered in src/cli/fork-loops/recovery-and-resume.test.ts
    expect(h.prompts).toEqual([])

    // one action after reconnect: resume at the cap sends nothing and replays nothing
    await service.resume('loop-1', {}, DESKTOP)
    await vi.waitFor(() => expect(h.row().state).toBe('paused'))
    expect(h.prompts).toEqual([])
    await service.edit('loop-1', { caps: { maxCostUsd: 5 } }, {}, DESKTOP)
    const raised = service.get('loop-1')
    if (raised === null) {
      throw new Error('loop-1 not readable after raising the limit')
    }
    expect(
      loopActionAvailability('resume', { loop: raised, capabilities: decisions, contact: 'live' })
    ).toEqual({ available: true })
    await service.resume('loop-1', {}, DESKTOP)
    await vi.waitFor(() => expect(h.row().state).toBe('completed'))
    expect(h.prompts).toHaveLength(1)
    expect(service.get('loop-1')).toMatchObject({
      budget: { costMicros: { spent: 3_500_000, held: 0 }, iterations: { used: 4 } }
    })
    await service.shutdown()
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})

it('keeps secrets an evaluator quoted out of the snapshot and the notification', async () => {
  const { h, service, notify } = createService({
    config: adaptiveLoop({
      adaptive: {
        version: 1,
        evidenceScope: 'loop',
        objective: {
          kind: 'complete',
          signals: [
            {
              id: 'judged',
              required: true,
              runWhen: 'every-iteration',
              probe: { kind: 'evaluator', condition: 'The report is complete' }
            }
          ]
        }
      },
      askBeforeNext: true,
      noProgress: true,
      caps: { maxIterations: 1 }
    })
  })
  h.tools.evaluate.mockResolvedValue({
    verdict: 'not-met',
    reason: 'the log prints api_key=abcdef123456'
  })
  await service.resume('loop-1', {}, DESKTOP)
  await vi.waitFor(() => expect(h.row().state).toBe('paused'))

  expect(JSON.stringify(h.store.listDecisions('loop-1', 1))).toContain('abcdef123456')
  const shown = JSON.stringify([
    service.get('loop-1'),
    notify.mock.calls.map(([, ...rest]) => rest)
  ])
  expect(shown).toContain('the log prints')
  expect(shown).not.toContain('abcdef123456')
})

describe('accepting unmeasured usage', () => {
  it('lets the loop continue only after a person enters an amount', async () => {
    const { h, service } = createService({
      config: adaptiveLoop({ caps: { maxCostUsd: 5, maxIterations: 9 } })
    })
    const operations = createLoopBudgetOperations({
      service,
      store: h.store,
      ledger: h.ledger,
      attempts: h.attempts,
      readSession: sessionReaderOf(h.deps),
      runtime: h.runtime
    })
    const paused = () => vi.waitFor(() => expect(h.row().pauseDetail).toBe('usage-unmeasured'))
    await service.resume('loop-1', {}, DESKTOP)
    await paused()
    await service.resume('loop-1', {}, DESKTOP)
    await paused()
    expect(h.prompts).toHaveLength(1)

    const { summary } = await operations.budget('loop-1')
    const params = {
      loopId: 'loop-1',
      operationId: summary.unmeasured[0]?.operationId ?? '',
      assumedCostUsd: 0.4
    }
    await expect(operations.acceptUnmeasured(params, OWN_AGENT)).rejects.toEqual(
      refusedWith('loop_limit_refused')
    )
    await expect(
      operations.acceptUnmeasured(params, { ...DESKTOP, kind: 'avatar' })
    ).rejects.toEqual(refusedWith('loop_limit_refused'))
    await expect(
      operations.acceptUnmeasured({ ...params, assumedCostUsd: undefined }, DESKTOP)
    ).rejects.toEqual(refusedWith('loop_invalid_transition'))
    const nextStep = (loop: LoopSnapshot | null) =>
      loop && adaptiveLoopView(loop, h.state.clock)?.next.code
    expect(nextStep(service.get('loop-1'))).toBe('accept-usage')
    const accepted = await operations.acceptUnmeasured(params, DESKTOP)
    expect(accepted).toMatchObject({
      state: 'paused',
      config: { caps: { maxCostUsd: 5 } },
      budget: { costMicros: { spent: 400_000, limit: 5_000_000 }, assumedMicros: 400_000 }
    })
    expect(nextStep(accepted)).toBe('resume')

    await service.resume('loop-1', {}, DESKTOP)
    await vi.waitFor(() => {
      expect(h.prompts).toHaveLength(2)
      expect(h.row().state).toBe('paused')
    })
  })

  it('has no budget to show for a Standard loop', async () => {
    const { h, service } = createService({})
    const { budget } = createLoopBudgetOperations({
      service,
      store: h.store,
      ledger: h.ledger,
      attempts: h.attempts,
      readSession: sessionReaderOf(h.deps),
      runtime: h.runtime
    })
    await expect(budget('loop-1')).rejects.toEqual(refusedWith('loop_config_unsupported'))
  })
})
