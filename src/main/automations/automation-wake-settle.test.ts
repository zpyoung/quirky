import { closeTestStores, createStore, testState } from '../persistence-test-harness'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Repo } from '../../shared/repo-types'
import { AutomationService } from './service'
import {
  AWAKE_CLOCK_HEARTBEAT_MS,
  AWAKE_CLOCK_IDLE_MS,
  createAwakeClock,
  type AwakeClock
} from '../awake-clock'
import {
  AUTOMATION_WAKE_HOLD_CAP_MS,
  AUTOMATION_WAKE_SETTLE_MS,
  AutomationWakeGate,
  automationSystemSettled
} from './automation-wake-settle'

const TICK_MS = 60_000
// The expected times below are offset-less, so they are local.
const HOST_TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone

vi.mock('electron', () => ({
  app: {
    getPath: () => testState.dir
  },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(`encrypted:${plaintext}`, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8').slice('encrypted:'.length)
  }
}))

const makeRepo = (): Repo => ({
  id: 'r1',
  path: '/repo',
  displayName: 'test',
  badgeColor: '#fff',
  addedAt: 1
})

describe('scheduled catch-up after a wake', () => {
  let clock: AwakeClock
  /** Sleep the fake monotonic counter missed: fake performance only moves with timers. */
  let countedSleep = 0

  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'quirky-automations-wake-test-'))
    vi.useFakeTimers({
      toFake: [
        'Date',
        'performance',
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        'setImmediate',
        'clearImmediate'
      ]
    })
    // Why: offset-less times are local, matching the schedule's local BYHOUR in any CI TZ.
    vi.setSystemTime(new Date('2026-11-09T08:00:00'))
    countedSleep = 0
    clock = createAwakeClock({
      wallNow: () => Date.now(),
      monotonicNow: () => performance.now() + countedSleep,
      after: (beat, ms) => {
        setTimeout(beat, ms)
      }
    })
  })

  afterEach(async () => {
    await closeTestStores()
    vi.useRealTimers()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  async function awakeFor(ms: number): Promise<void> {
    await vi.advanceTimersByTimeAsync(ms)
  }

  /** Asleep: no timers run; the wall clock and the macOS monotonic counter move on. */
  function asleepUntil(when: string): void {
    const ms = new Date(when).getTime() - Date.now()
    vi.setSystemTime(Date.now() + ms)
    countedSleep += ms
  }

  async function scheduledService(opts: { tickMs?: number; graceMinutes?: number } = {}) {
    const tickMs = opts.tickMs ?? TICK_MS
    const store = await createStore()
    store.addRepo(makeRepo())
    const automation = store.createAutomation({
      name: 'GitHub i18n issue and PR scan',
      prompt: 'Scan',
      agentId: 'codex',
      projectId: 'r1',
      workspaceMode: 'existing',
      workspaceId: 'r1::wt1',
      timezone: HOST_TIME_ZONE,
      rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
      dtstart: new Date('2026-11-08T00:00:00').getTime(),
      missedRunGraceMinutes: opts.graceMinutes ?? 720
    })
    const launch = vi.fn(async () => ({ workspaceId: 'wt-1', terminalSessionId: 'tab-1' }))
    const service = new AutomationService(store, {
      tickMs,
      headlessDispatcher: launch
    })
    service.wakeGate.settled = () => automationSystemSettled(clock)
    service.start()
    await awakeFor(tickMs)
    const statuses = () => store.listAutomationRuns(automation.id).map((run) => run.status)
    return { store, automation, launch, service, statuses }
  }

  it('does not start a missed run during a dark wake, then catches it up once awake and stable', async () => {
    // A one-second tick runs the scheduler inside the two-second dark wake.
    const { store, automation, launch, service, statuses } = await scheduledService({
      tickMs: 1_000
    })

    // The machine sleeps through 09:00 and dark-wakes at 09:08:30 with no resume event.
    clock.suspend()
    asleepUntil('2026-11-09T09:08:30')
    await awakeFor(2_000)
    expect(statuses()).toEqual([])

    // Back to sleep, then a full wake at 09:19:37.
    asleepUntil('2026-11-09T09:19:37')
    clock.resume()
    await awakeFor(AUTOMATION_WAKE_SETTLE_MS - 1_000)
    expect(statuses()).toEqual([])
    expect(launch).not.toHaveBeenCalled()

    await awakeFor(2_000)
    await vi.waitFor(() => expect(statuses()).toEqual(['dispatched']))
    expect(store.listAutomationRuns(automation.id)[0]!.scheduledFor).toBe(
      new Date('2026-11-09T09:00:00').getTime()
    )
    expect(launch).toHaveBeenCalledOnce()
    service.stop()
  })

  it('also waits after a sleep that no power event reported', async () => {
    const { launch, service, statuses } = await scheduledService({ tickMs: 1_000 })

    asleepUntil('2026-11-09T09:08:30')
    await awakeFor(2_000)
    expect(statuses()).toEqual([])
    expect(launch).not.toHaveBeenCalled()

    await awakeFor(AUTOMATION_WAKE_SETTLE_MS)
    await vi.waitFor(() => expect(statuses()).toEqual(['dispatched']))
    service.stop()
  })

  it('does not let the wait after a wake use up a zero-minute grace', async () => {
    const { store, automation, service, statuses } = await scheduledService({ graceMinutes: 0 })

    // Without the wait, the 09:01:01 tick would have launched this run inside its grace.
    clock.suspend()
    asleepUntil('2026-11-09T09:00:01')
    clock.resume()
    await awakeFor(TICK_MS)
    expect(statuses()).toEqual([])

    await awakeFor(TICK_MS)
    await vi.waitFor(() => expect(statuses()).toEqual(['dispatched']))
    expect(store.listAutomationRuns(automation.id)[0]!.scheduledFor).toBe(
      new Date('2026-11-09T09:00:00').getTime()
    )
    service.stop()
  })

  it('still skips a run that was already past its grace when the machine woke', async () => {
    const { launch, service, statuses } = await scheduledService({ graceMinutes: 0 })

    clock.suspend()
    asleepUntil('2026-11-09T09:03:00')
    clock.resume()
    await awakeFor(2 * TICK_MS)
    await vi.waitFor(() => expect(statuses()).toEqual(['skipped_missed']))
    expect(launch).not.toHaveBeenCalled()
    service.stop()
  })

  it('judges a held occurrence by the grace the user set after it was held', async () => {
    const { store, automation, launch, service, statuses } = await scheduledService({
      graceMinutes: 720
    })

    clock.suspend()
    asleepUntil('2026-11-09T09:05:00')
    clock.resume()
    await awakeFor(TICK_MS)
    expect(statuses()).toEqual([])
    store.updateAutomation(automation.id, { missedRunGraceMinutes: 0 })

    await awakeFor(TICK_MS)
    await vi.waitFor(() => expect(statuses()).toEqual(['skipped_missed']))
    expect(launch).not.toHaveBeenCalled()
    service.stop()
  })

  it('does not keep a held occurrence across a pause', async () => {
    const { store, automation, launch, service, statuses } = await scheduledService({
      graceMinutes: 0
    })
    // Another enabled automation keeps the gate closed (and its holds kept) through the pause.
    store.createAutomation({
      name: 'Nightly',
      prompt: 'Scan',
      agentId: 'codex',
      projectId: 'r1',
      workspaceMode: 'existing',
      workspaceId: 'r1::wt1',
      timezone: HOST_TIME_ZONE,
      rrule: 'FREQ=DAILY;BYHOUR=23;BYMINUTE=0',
      dtstart: new Date('2026-11-08T00:00:00').getTime()
    })

    clock.suspend()
    asleepUntil('2026-11-09T09:00:01')
    clock.resume()
    await awakeFor(TICK_MS)
    store.updateAutomation(automation.id, { enabled: false })
    clock.suspend()
    asleepUntil('2026-11-09T11:00:00')
    clock.resume()
    await awakeFor(TICK_MS)
    store.updateAutomation(automation.id, { enabled: true })

    await awakeFor(AUTOMATION_WAKE_SETTLE_MS + TICK_MS)
    expect(statuses()).toEqual([])
    expect(launch).not.toHaveBeenCalled()
    service.stop()
  })

  it('waits for the next future run when resumed within grace of one missed while paused', async () => {
    const { store, automation, launch, service, statuses } = await scheduledService()

    store.updateAutomation(automation.id, { enabled: false })
    await awakeFor(new Date('2026-11-09T15:00:00').getTime() - Date.now())
    const resumed = store.updateAutomation(automation.id, { enabled: true })
    expect(resumed.nextRunAt).toBe(new Date('2026-11-10T09:00:00').getTime())

    await awakeFor(2 * TICK_MS)
    expect(statuses()).toEqual([])
    expect(launch).not.toHaveBeenCalled()
    service.stop()
  })

  /** Holds today's 09:00 zero-grace occurrence: resume at 09:00:01, held by the 09:01:01 tick. */
  async function holdZeroGraceOccurrence() {
    clock.suspend()
    asleepUntil('2026-11-09T09:00:01')
    clock.resume()
    await awakeFor(TICK_MS)
  }

  /** A run of yesterday's occurrence, still open so its completion lands during a hold. */
  async function priorDispatchedRun(
    store: Awaited<ReturnType<typeof scheduledService>>['store'],
    service: AutomationService,
    automationId: string
  ) {
    const automation = store.listAutomations().find((entry) => entry.id === automationId)!
    const run = store.createAutomationRun(automation, new Date('2026-11-08T09:00:00').getTime())
    await service.markDispatchResult({
      runId: run.id,
      status: 'dispatched',
      workspaceId: 'r1::wt1',
      terminalSessionId: 'tab-0',
      terminalPtyId: 'pty-0'
    })
    return run
  }

  const updatedAt = (
    store: Awaited<ReturnType<typeof scheduledService>>['store'],
    automationId: string
  ) => store.listAutomations().find((entry) => entry.id === automationId)!.updatedAt

  it('keeps a held occurrence when an earlier run completes during the hold', async () => {
    const { store, automation, launch, service } = await scheduledService({ graceMinutes: 0 })
    const prior = await priorDispatchedRun(store, service, automation.id)
    const todays = () =>
      store
        .listAutomationRuns(automation.id)
        .filter((run) => run.id !== prior.id)
        .map((run) => run.status)

    await holdZeroGraceOccurrence()
    expect(todays()).toEqual([])
    const heldUpdatedAt = updatedAt(store, automation.id)
    // 09:01:31: the completion watcher reports the earlier run, which also writes its usage.
    await awakeFor(TICK_MS / 2)
    await service.markDispatchResult({ runId: prior.id, status: 'completed' })
    expect(updatedAt(store, automation.id)).not.toBe(heldUpdatedAt)

    await awakeFor(TICK_MS / 2)
    await vi.waitFor(() => expect(todays()).toEqual(['dispatched']))
    expect(launch).toHaveBeenCalledOnce()
    service.stop()
  })

  it('keeps a held occurrence through usage and retention writes for an earlier run', async () => {
    const { store, automation, launch, service } = await scheduledService({ graceMinutes: 0 })
    const prior = await priorDispatchedRun(store, service, automation.id)
    await service.markDispatchResult({ runId: prior.id, status: 'completed' })
    const todays = () =>
      store
        .listAutomationRuns(automation.id)
        .filter((run) => run.id !== prior.id)
        .map((run) => run.status)

    await holdZeroGraceOccurrence()
    const heldUpdatedAt = updatedAt(store, automation.id)
    await awakeFor(TICK_MS / 4)
    // Usage enrichment rewrites the finished run.
    const usage = store.listAutomationRuns(automation.id).find((run) => run.id === prior.id)!.usage!
    store.updateAutomationRun({
      runId: prior.id,
      status: 'completed',
      usage: { ...usage, collectedAt: Date.now() }
    })
    await awakeFor(TICK_MS / 4)
    // Terminal retention sleeps, then forgets, the earlier run's terminal.
    await service.markDispatchResult({
      runId: prior.id,
      status: 'completed',
      terminalPtyId: null
    })
    await service.markDispatchResult({
      runId: prior.id,
      status: 'completed',
      terminalSessionId: null,
      terminalPaneKey: null
    })
    expect(updatedAt(store, automation.id)).not.toBe(heldUpdatedAt)

    await awakeFor(TICK_MS / 2)
    await vi.waitFor(() => expect(todays()).toEqual(['dispatched']))
    expect(launch).toHaveBeenCalledOnce()
    service.stop()
  })

  it('keeps a held occurrence across a rename', async () => {
    const { store, automation, service, statuses } = await scheduledService({ graceMinutes: 0 })

    await holdZeroGraceOccurrence()
    store.updateAutomation(automation.id, { name: 'Renamed scan' })

    await awakeFor(TICK_MS)
    await vi.waitFor(() => expect(statuses()).toEqual(['dispatched']))
    service.stop()
  })

  it('keeps a held occurrence when an automation that is already on is enabled again', async () => {
    const { store, automation, service, statuses } = await scheduledService({ graceMinutes: 0 })

    await holdZeroGraceOccurrence()
    store.updateAutomation(automation.id, { enabled: true })

    await awakeFor(TICK_MS)
    await vi.waitFor(() => expect(statuses()).toEqual(['dispatched']))
    service.stop()
  })

  it('lets the clock heartbeat idle out while no automation is enabled', async () => {
    const beats = vi.fn()
    clock = createAwakeClock({
      wallNow: () => Date.now(),
      monotonicNow: () => performance.now() + countedSleep,
      after: (beat, ms) => {
        setTimeout(() => {
          beats()
          beat()
        }, ms)
      }
    })
    const store = await createStore()
    store.addRepo(makeRepo())
    const service = new AutomationService(store, {
      tickMs: TICK_MS,
      headlessDispatcher: vi.fn()
    })
    service.wakeGate.settled = () => automationSystemSettled(clock)
    service.start()
    await awakeFor(60 * 60_000)
    expect(beats).not.toHaveBeenCalled()

    // Enabling one restarts it on the next tick.
    const automation = store.createAutomation({
      name: 'Scan',
      prompt: 'Scan',
      agentId: 'codex',
      projectId: 'r1',
      workspaceMode: 'existing',
      workspaceId: 'r1::wt1',
      timezone: HOST_TIME_ZONE,
      rrule: 'FREQ=DAILY;BYHOUR=23;BYMINUTE=0',
      dtstart: new Date('2026-11-08T00:00:00').getTime()
    })
    await awakeFor(TICK_MS + 2 * AWAKE_CLOCK_HEARTBEAT_MS)
    expect(beats).toHaveBeenCalledTimes(2)

    // Pausing it lets the heartbeat stop once the idle window passes.
    store.updateAutomation(automation.id, { enabled: false })
    await awakeFor(AWAKE_CLOCK_IDLE_MS + AWAKE_CLOCK_HEARTBEAT_MS)
    const settledCount = beats.mock.calls.length
    await awakeFor(60 * 60_000)
    expect(beats).toHaveBeenCalledTimes(settledCount)
    service.stop()
  })

  it('runs an on-time occurrence on a machine that stayed awake', async () => {
    const { service, statuses } = await scheduledService()
    await awakeFor(new Date('2026-11-09T09:00:30').getTime() - Date.now())
    await vi.waitFor(() => expect(statuses()).toEqual(['dispatched']))
    service.stop()
  })
})
describe('missed-run grace after a wake (daily 09:00 run, 60 min grace)', () => {
  let clock: AwakeClock
  /** Sleep the fake monotonic counter missed: fake performance only moves with timers. */
  let countedSleep = 0

  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'quirky-automations-wake-grace-test-'))
    vi.useFakeTimers({
      toFake: [
        'Date',
        'performance',
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        'setImmediate',
        'clearImmediate'
      ]
    })
    // Why: offset-less times are local, matching the schedule's local BYHOUR in any CI TZ.
    vi.setSystemTime(new Date('2026-11-09T08:00:00'))
    countedSleep = 0
    clock = createAwakeClock({
      wallNow: () => Date.now(),
      monotonicNow: () => performance.now() + countedSleep,
      after: (beat, ms) => {
        setTimeout(beat, ms)
      }
    })
  })

  afterEach(async () => {
    await closeTestStores()
    vi.useRealTimers()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  async function awakeFor(ms: number): Promise<void> {
    await vi.advanceTimersByTimeAsync(ms)
  }

  /** Asleep: no timers run; the wall clock and the macOS monotonic counter move on. */
  function asleepUntil(when: string): void {
    const ms = new Date(when).getTime() - Date.now()
    vi.setSystemTime(Date.now() + ms)
    countedSleep += ms
  }

  /** Wakes at `when` and stays awake past the settle wait and one more tick. */
  async function wakeAndSettle(when: string): Promise<void> {
    asleepUntil(when)
    clock.resume()
    await awakeFor(5 * TICK_MS)
  }

  async function scheduledService() {
    const store = await createStore()
    store.addRepo(makeRepo())
    const automation = store.createAutomation({
      name: 'Daily health report',
      prompt: 'Report',
      agentId: 'claude',
      projectId: 'r1',
      workspaceMode: 'existing',
      workspaceId: 'r1::wt1',
      timezone: HOST_TIME_ZONE,
      rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
      dtstart: new Date('2026-11-08T00:00:00').getTime(),
      missedRunGraceMinutes: 60
    })
    const launch = vi.fn(async () => ({ workspaceId: 'wt-1', terminalSessionId: 'tab-1' }))
    const service = new AutomationService(store, {
      tickMs: TICK_MS,
      headlessDispatcher: launch
    })
    service.wakeGate.settled = () => automationSystemSettled(clock)
    const statuses = () => store.listAutomationRuns(automation.id).map((run) => run.status)
    return { launch, service, statuses }
  }

  it('skips a run when its only wakes inside grace were dark wakes and the real wake is a day later', async () => {
    const { launch, service, statuses } = await scheduledService()
    service.start()
    await awakeFor(TICK_MS)
    clock.suspend()

    // Two dark wakes inside grace, each shorter than the settle wait.
    asleepUntil('2026-11-09T09:10:00')
    await awakeFor(TICK_MS + 1_000)
    asleepUntil('2026-11-09T09:40:00')
    await awakeFor(TICK_MS + 1_000)

    await wakeAndSettle('2026-11-10T08:00:00')

    expect(statuses()).toEqual(['skipped_missed'])
    expect(launch).not.toHaveBeenCalled()
    service.stop()
  })

  it('credits the whole wait when the overdue tick fires before the resume event', async () => {
    const { launch, service, statuses } = await scheduledService()
    service.start()
    await awakeFor(2 * TICK_MS - 1_000)
    clock.suspend()

    // The lid opens at 10:01:30 and the overdue tick fires before resume is delivered, so
    // the settle wait ends a tick later, at 10:04:30.
    asleepUntil('2026-11-09T10:01:29')
    await awakeFor(1_500)
    clock.resume()
    await awakeFor(5 * TICK_MS)

    await vi.waitFor(() => expect(statuses()).toEqual(['dispatched']))
    expect(launch).toHaveBeenCalledOnce()
    service.stop()
  })
})

// Why: a napping or stalled process can read as freshly woken over and over; holds must end.
describe('wake gate hold cap', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate reads only enabled.
  const rows = { listAutomations: () => [{ enabled: true }] } as never

  /** Holds a pass every tick from `from` up to, not including, `to`. */
  function holdEachTick(gate: AutomationWakeGate, from: number, to: number): void {
    for (let at = from; at < to; at += TICK_MS) {
      expect(gate.admit(rows, at, TICK_MS)).toBeNull()
    }
  }

  it('admits after five minutes of continuous holds and until the clock settles', () => {
    let settled = false
    const gate = new AutomationWakeGate()
    gate.settled = () => settled
    holdEachTick(gate, 0, AUTOMATION_WAKE_HOLD_CAP_MS)
    expect(gate.admit(rows, AUTOMATION_WAKE_HOLD_CAP_MS, TICK_MS)).toBe(
      AUTOMATION_WAKE_SETTLE_MS + TICK_MS
    )
    expect(gate.admit(rows, AUTOMATION_WAKE_HOLD_CAP_MS + TICK_MS, TICK_MS)).toBe(0)
    settled = true
    expect(gate.admit(rows, AUTOMATION_WAKE_HOLD_CAP_MS + 2 * TICK_MS, TICK_MS)).toBe(0)
    settled = false
    expect(gate.admit(rows, AUTOMATION_WAKE_HOLD_CAP_MS + 3 * TICK_MS, TICK_MS)).toBeNull()
  })

  it('starts a new stretch after a sleep between held passes', () => {
    const gate = new AutomationWakeGate()
    gate.settled = () => false
    holdEachTick(gate, 0, 2 * TICK_MS)
    // Thirty minutes asleep, then held again: the earlier holds do not count toward the cap.
    holdEachTick(gate, 30 * 60_000, 30 * 60_000 + AUTOMATION_WAKE_HOLD_CAP_MS)
  })

  it('credits nothing on a settled pass after an earlier hold was admitted', () => {
    let settled = false
    const gate = new AutomationWakeGate()
    gate.settled = () => settled
    expect(gate.admit(rows, 0, TICK_MS)).toBeNull()
    settled = true
    expect(gate.admit(rows, 30_000, TICK_MS)).toBe(30_000)
    expect(gate.admit(rows, 10 * 60_000, TICK_MS)).toBe(0)
  })
})
