import { afterEach, describe, expect, it, vi } from 'vitest'
import { RECOVERY_LIMITS, type RecoveryState } from '../../packages/plugin-sdk/recovery-state'
import { LOOP_WAIT_TEXT } from '../../shared/fork-loops/loop-recovery-text'
import type { LoopErrorCode, LoopSnapshot } from '../../shared/fork-loops/loop-types'
import { adaptiveLoop } from './loop-budget.test-support'
import {
  closeHarnessDatabases,
  createHarness,
  FAIL,
  type Harness
} from './loop-driver.test-support'
import { LoopDatabase } from './loop-database'
import { createLoopOwnerDecisions, proposeLoopDecision } from './loop-owner-decisions'
import { LoopService, type LoopServiceDeps } from './loop-service'
import { unconfirmedAgentsIn } from './loop-unconfirmed-agents'

afterEach(() => {
  vi.restoreAllMocks()
  closeHarnessDatabases()
})

const PROMPT = 'fix the failing tests'
const refusedWith = (code: LoopErrorCode) => expect.objectContaining({ code })

/** The loop's host after a restart, on the same database. */
function restarted(h: Harness, deps: Partial<LoopServiceDeps> = {}): LoopService {
  const service = new LoopService({
    store: h.store,
    runtime: h.runtime,
    driverDeps: h.deps,
    notify: vi.fn(),
    now: () => h.state.clock,
    ...deps
  })
  service.start()
  return service
}

function recoveryOf(loop: LoopSnapshot | null): RecoveryState {
  if (!loop?.recovery) {
    throw new Error('The loop has no recovery state')
  }
  return loop.recovery
}

const actionOf = (state: RecoveryState, action: string, item = 0) =>
  state.items[item]?.actions.find((offered) => offered.action === action)

async function interruptedTurn(config: Parameters<typeof adaptiveLoop>[0] = {}): Promise<Harness> {
  const h = createHarness({
    paid: true,
    config: adaptiveLoop(config),
    tree: () => 'same',
    checks: Array(6).fill(FAIL)
  })
  // the harness clock would otherwise run on and end the turn of the host that is gone
  h.deps.sleep = (_ms, signal) =>
    new Promise((resolve) => signal.addEventListener('abort', () => resolve()))
  h.steps.push(
    ({ signal }) =>
      new Promise((resolve) => {
        signal.addEventListener('abort', () => resolve({ kind: 'aborted' }))
      })
  )
  h.driver.start()
  await vi.waitFor(() => expect(h.observeIteration).toHaveBeenCalled())
  return h
}

describe('why a loop waits', () => {
  it('says that a prompt from before a restart may have been acted on, without quoting it', async () => {
    const h = await interruptedTurn()
    const recovery = recoveryOf(restarted(h).get('loop-1'))

    expect(recovery).toMatchObject({
      owner: { engine: 'loops', runId: 'loop-1' },
      status: 'paused',
      revision: h.row().revisions.action,
      taskProgress: { round: 1, attempt: 0, status: 'interrupted' },
      requiredChildren: { state: 'not-tracked' },
      counters: {
        unknownEffects: { state: 'counted', value: 1 },
        orphanedChildren: { state: 'not-tracked' }
      }
    })
    expect(recovery.items).toMatchObject([
      {
        cause: 'loop_turn_unconfirmed',
        uncertainty: 'outcome-unknown',
        text: LOOP_WAIT_TEXT.loop_turn_unconfirmed
      }
    ])
    expect(actionOf(recovery, 'retry')).toMatchObject({
      available: true,
      reason: 'use-loop-resume'
    })
    expect(h.prompts[0]?.prompt).toContain(PROMPT)
    expect(JSON.stringify(recovery)).not.toContain(PROMPT)
  })

  it('claims nothing about a prompt that was never sent', () => {
    const h = createHarness({ config: adaptiveLoop() })
    h.store.insertIteration('loop-1', { n: 1, attempt: 0, promptSent: '', startedAt: 1 })
    const recovery = recoveryOf(restarted(h).get('loop-1'))

    expect(recovery.items).toMatchObject([
      { cause: 'loop_paused', uncertainty: 'none', text: 'Interrupted by an app restart' }
    ])
    expect(recovery.counters).toMatchObject({
      unknownEffects: { state: 'counted', value: 0 },
      // when it paused isn't stored
      blockedSince: { state: 'unknown' }
    })
  })

  it('claims nothing about a turn that settled before the host was lost', () => {
    const h = createHarness({
      config: adaptiveLoop(),
      loop: { state: 'paused', pauseReason: 'unverifiable' }
    })
    const turn = { attempt: 0, promptSent: PROMPT, startedAt: 1 }
    h.store.insertIteration('loop-1', { ...turn, n: 1, endedAt: 2, endReason: 'settled' })
    const service = restarted(h)
    const causes = () => recoveryOf(service.get('loop-1')).items.map(({ cause }) => cause)
    expect(causes()).toEqual(['loop_paused'])

    h.store.insertIteration('loop-1', { ...turn, n: 2 })
    expect(causes()).toEqual(['loop_turn_unconfirmed'])
  })

  it('names the operation whose time nobody knows until a person says what to count', async () => {
    const h = await interruptedTurn({
      caps: { maxActiveMinutes: 60 },
      budget: { required: ['time'] }
    })
    const service = restarted(h)
    await service.resume('loop-1')
    await vi.waitFor(() => expect(h.row().pauseDetail).toBe('usage-unmeasured'))
    const waiting = recoveryOf(service.get('loop-1'))
    const [operation] = service.get('loop-1')?.budget?.unmeasured ?? []

    expect(waiting.items).toMatchObject([
      { cause: 'loop_usage_unmeasured', subject: { id: operation?.operationId } }
    ])
    expect(actionOf(waiting, 'retry')).toMatchObject({
      available: false,
      reason: 'answer-loop-usage'
    })

    h.ledger.acceptUnmeasured('loop-1', {
      opId: operation?.operationId ?? '',
      assumedMicros: null,
      assumedActiveMs: 60 * 60_000,
      by: 'desktop'
    })
    const answered = recoveryOf(service.get('loop-1'))
    expect(answered.items).toMatchObject([{ cause: 'loop_paused' }])
    expect(actionOf(answered, 'retry')).toMatchObject({ available: true })
  })

  it('shows one open decision, the same before and after a restart', async () => {
    const database = new LoopDatabase(':memory:')
    const h = createHarness({ database, config: adaptiveLoop() })
    const decisions = () => createLoopOwnerDecisions({ database, executors: {}, now: () => 2 })
    proposeLoopDecision(
      { database, store: h.store, now: () => 1, newId: () => 'decision-1' },
      'loop-1',
      {
        kind: 'reset',
        objectiveRevision: 1,
        title: 'Start a fresh session',
        reason: 'The files got worse',
        evidenceIteration: null,
        preview: { files: [], keeps: [], cannotUndo: [] }
      }
    )
    const before = recoveryOf(restarted(h, { ownerDecisions: decisions() }).get('loop-1'))
    const service = restarted(h, { ownerDecisions: decisions() })
    const after = recoveryOf(service.get('loop-1'))

    expect(after.items).toEqual(before.items)
    expect(after.items).toMatchObject([{ cause: 'loop_decision_open', decisionId: 'decision-1' }])
    expect(after.counters.blockedSince).toEqual({
      state: 'counted',
      value: new Date(1).toISOString()
    })
    expect(actionOf(after, 'retry')).toMatchObject({
      available: false,
      reason: 'answer-loop-decision'
    })
    await expect(service.resume('loop-1', { expectedRevision: after.revision })).rejects.toEqual(
      refusedWith('loop_decision_required')
    )
    expect(h.prompts).toEqual([])
  })

  it('keeps agents nobody can see apart from none and from unreadable', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const h = createHarness({
      config: adaptiveLoop(),
      loop: { state: 'paused', pauseReason: 'user' }
    })
    const agent = (index: number) => ({
      opId: `op-${index}`,
      n: 1,
      attempt: 0,
      startedAt: index,
      wasAskedToStop: false
    })
    const counted = recoveryOf(
      restarted(h, {
        unconfirmedAgents: () => Array.from({ length: 30 }, (_, index) => agent(index))
      }).get('loop-1')
    )
    expect(counted.counters.orphanedChildren).toEqual({ state: 'counted', value: 30 })
    expect(counted.items).toHaveLength(RECOVERY_LIMITS.items)
    expect(counted.omitted).toBe(31 - RECOVERY_LIMITS.items)
    expect(actionOf(counted, 'retry', 1)).toMatchObject({ reason: 'needs-proof' })

    const unreadable = unconfirmedAgentsIn({
      openSessions: () => {
        throw new Error('database is busy')
      }
    })
    expect(
      recoveryOf(restarted(h, { unconfirmedAgents: unreadable }).get('loop-1')).counters
    ).toMatchObject({
      orphanedChildren: { state: 'unknown' },
      unknownEffects: { state: 'unknown' }
    })
  })

  it('leaves a Standard loop as it was', () => {
    const h = createHarness({ loop: { state: 'paused', pauseReason: 'user' } })
    expect(restarted(h).get('loop-1')).not.toHaveProperty('recovery')
  })
})

it('refuses an action read before the host restarted, and starts or ends nothing', async () => {
  const h = await interruptedTurn()
  const stale = h.row().revisions.action
  const service = restarted(h)
  const current = recoveryOf(service.get('loop-1')).revision
  expect(current).not.toBe(stale)

  await expect(service.stop('loop-1', 'now', { expectedRevision: stale })).rejects.toEqual(
    refusedWith('loop_changed')
  )
  await expect(service.resume('loop-1', { expectedRevision: stale })).rejects.toEqual(
    refusedWith('loop_changed')
  )
  expect(h.row()).toMatchObject({ state: 'paused', revisions: { action: current } })
  expect(h.prompts).toHaveLength(1)

  const stopped = await service.stop('loop-1', 'now', { expectedRevision: current })
  expect(stopped.state).toBe('stopped')
  expect(recoveryOf(stopped).items).toEqual([])
  await expect(service.resume('loop-1', { expectedRevision: current })).rejects.toEqual(
    refusedWith('loop_invalid_transition')
  )
})
