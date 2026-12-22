import { afterEach, describe, expect, it } from 'vitest'
import {
  GENERAL_CAP,
  GitAdmissionScheduler,
  _gitAdmissionSnapshotForTests,
  _resetGitAdmissionForTests,
  acquireGitAdmission
} from './git-subprocess-admission'
import type { GitAdmissionEvent } from '../../../shared/git-admission-state'

const local = (tier: 'interactive' | 'status' | 'background' = 'status') => ({
  args: ['status'],
  cwd: '/repo',
  tier
})

const schedulerWithOneSlot = (now: () => number = () => 0): GitAdmissionScheduler =>
  new GitAdmissionScheduler({
    generalCap: 1,
    networkCap: 1,
    generalHeadroom: 1,
    networkHeadroom: 1,
    now
  })

afterEach(() => {
  delete process.env.QUIRKY_GIT_ADMISSION_DISABLED
  _resetGitAdmissionForTests()
})

describe('GitAdmissionScheduler', () => {
  it('pins the global base budget bounds', () => {
    expect(GENERAL_CAP).toBeGreaterThanOrEqual(2)
    expect(GENERAL_CAP).toBeLessThanOrEqual(4)
  })

  it('keeps base and headroom counters separate and grants interactive all-headroom', async () => {
    const scheduler = schedulerWithOneSlot()
    const base = await scheduler.acquire(local('background'))
    const interactive = await scheduler.acquire({
      ...local('interactive'),
      cwd: '/repo'
    })

    expect(scheduler.snapshot().budgets).toMatchObject({
      general: { baseUsed: 1, headroomUsed: 1 }
    })

    base.release()
    expect(scheduler.snapshot().budgets.general).toEqual({ baseUsed: 0, headroomUsed: 1 })
    interactive.release()
    expect(scheduler.snapshot().budgets.general).toEqual({ baseUsed: 0, headroomUsed: 0 })
  })

  it('partitions network and general budgets', async () => {
    const scheduler = schedulerWithOneSlot()
    const fetch = await scheduler.acquire({
      args: ['fetch'],
      cwd: '/repo',
      tier: 'background'
    })
    const status = await scheduler.acquire({
      args: ['status'],
      cwd: '/repo',
      tier: 'status'
    })

    expect(scheduler.snapshot().budgets).toMatchObject({
      network: { baseUsed: 1, headroomUsed: 0 },
      general: { baseUsed: 1, headroomUsed: 0 }
    })
    fetch.release()
    status.release()
  })

  it('uses network headroom for an interactive push', async () => {
    const scheduler = schedulerWithOneSlot()
    const fetch = await scheduler.acquire({
      args: ['fetch'],
      cwd: '/repo',
      tier: 'background'
    })
    const push = await scheduler.acquire({
      args: ['push'],
      cwd: '/repo',
      tier: 'interactive'
    })

    expect(scheduler.snapshot().budgets).toMatchObject({
      network: { baseUsed: 1, headroomUsed: 1 }
    })
    fetch.release()
    push.release()
  })

  it('admits interactive work when the general base is full', async () => {
    const scheduler = new GitAdmissionScheduler({
      generalCap: 2,
      generalHeadroom: 2
    })
    const request = { cwd: '/repo' }
    const background = await Promise.all([
      scheduler.acquire({ ...request, args: ['status'], tier: 'background' }),
      scheduler.acquire({ ...request, args: ['status'], tier: 'background' })
    ])
    const interactive = await scheduler.acquire({
      ...request,
      args: ['status'],
      tier: 'interactive'
    })

    expect(scheduler.snapshot().budgets).toMatchObject({
      general: { baseUsed: 2, headroomUsed: 1 }
    })
    background.forEach((grant) => grant.release())
    interactive.release()
  })

  it('gives the freed base slot to aged work when fresh interactive work took headroom', async () => {
    let now = 0
    const scheduler = schedulerWithOneSlot(() => now)
    const running = await scheduler.acquire(local('status'))
    const agedPromise = scheduler.acquire({
      ...local('background'),
      cwd: '/repo'
    })
    now = 30_000
    const interactive = await scheduler.acquire({
      ...local('interactive'),
      cwd: '/repo'
    })

    expect(scheduler.snapshot().budgets.general).toEqual({ baseUsed: 1, headroomUsed: 1 })
    running.release()
    const aged = await agedPromise
    expect(scheduler.snapshot().budgets.general).toEqual({ baseUsed: 1, headroomUsed: 1 })
    aged.release()
    interactive.release()
  })

  it('removes an aborted queued waiter without changing occupancy', async () => {
    const scheduler = schedulerWithOneSlot()
    const running = await scheduler.acquire(local())
    const controller = new AbortController()
    const queued = scheduler.acquire({ ...local(), signal: controller.signal })
    controller.abort()

    await expect(queued).rejects.toMatchObject({ name: 'AbortError' })
    expect(scheduler.snapshot()).toMatchObject({
      queued: 0,
      budgets: { general: { baseUsed: 1, headroomUsed: 0 } }
    })
    running.release()
  })

  it('drops canceled waiters while the only permit stays saturated', async () => {
    const scheduler = schedulerWithOneSlot()
    const running = await scheduler.acquire(local())
    const canceled: Promise<void>[] = []

    for (let index = 0; index < 4_000; index += 1) {
      const controller = new AbortController()
      const request = scheduler.acquire({ ...local(), signal: controller.signal }).then(
        () => undefined,
        (error) => expect(error).toMatchObject({ name: 'AbortError' })
      )
      controller.abort()
      canceled.push(request)
    }
    await Promise.all(canceled)

    expect(scheduler.snapshot().queued).toBe(0)
    running.release()
  })

  it('does not decrement for an already-aborted signal with a free slot', async () => {
    const scheduler = schedulerWithOneSlot()
    const controller = new AbortController()
    controller.abort()

    await expect(
      scheduler.acquire({ ...local(), signal: controller.signal })
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(scheduler.snapshot()).toEqual({
      queued: 0,
      queuedWaiters: [],
      budgets: {}
    })
  })

  it('returns a grant selected in the same tick when abort wins delivery', async () => {
    const scheduler = schedulerWithOneSlot()
    const running = await scheduler.acquire(local())
    const controller = new AbortController()
    const queued = scheduler.acquire({ ...local(), signal: controller.signal })

    running.release()
    controller.abort()

    await expect(queued).rejects.toMatchObject({ name: 'AbortError' })
    expect(scheduler.snapshot()).toMatchObject({
      queued: 0,
      budgets: { general: { baseUsed: 0, headroomUsed: 0 } }
    })
  })

  it('preserves FIFO after removing an aborted interactive waiter', async () => {
    const scheduler = schedulerWithOneSlot()
    const running = await scheduler.acquire(local())
    const firstController = new AbortController()
    const first = scheduler.acquire({ ...local('interactive'), signal: firstController.signal })
    const second = scheduler.acquire(local('interactive'))
    const third = scheduler.acquire(local('interactive'))
    firstController.abort()
    await expect(first).rejects.toMatchObject({ name: 'AbortError' })

    running.release()
    const secondGrant = await second
    secondGrant.release()
    const thirdGrant = await third
    thirdGrant.release()
  })

  it('completes a background burst while interactive work uses reserved headroom', async () => {
    const scheduler = new GitAdmissionScheduler({ generalCap: 2, generalHeadroom: 1 })
    const order: number[] = []
    const background = Array.from({ length: 20 }, (_, index) =>
      scheduler.acquire(local('background')).then((grant) => {
        order.push(index)
        grant.release()
      })
    )
    let interactiveRan = false
    const interactive = scheduler.acquire(local('interactive')).then((grant) => {
      interactiveRan = true
      grant.release()
    })

    await Promise.all([...background, interactive])
    expect(interactiveRan).toBe(true)
    expect(order).toEqual(Array.from({ length: 20 }, (_, index) => index))
  })

  it('drains a large saturated FIFO burst without retaining settled waiters', async () => {
    const scheduler = new GitAdmissionScheduler({ generalCap: 1, generalHeadroom: 0 })
    const running = await scheduler.acquire(local('status'))
    const count = 4_000
    const order: number[] = []
    const queued = Array.from({ length: count }, (_, index) =>
      scheduler.acquire(local('background')).then((grant) => {
        order.push(index)
        grant.release()
      })
    )

    expect(scheduler.snapshot().queued).toBe(count)
    running.release()
    await Promise.all(queued)

    expect(order).toEqual(Array.from({ length: count }, (_, index) => index))
    expect(scheduler.snapshot()).toMatchObject({ queued: 0, queuedWaiters: [] })
  })

  it('captures killswitch state in each release closure', async () => {
    const scheduler = schedulerWithOneSlot()
    _resetGitAdmissionForTests(scheduler)
    process.env.QUIRKY_GIT_ADMISSION_DISABLED = '1'
    const bypass = await acquireGitAdmission(local())
    delete process.env.QUIRKY_GIT_ADMISSION_DISABLED
    bypass.release()
    expect(_gitAdmissionSnapshotForTests().budgets.general).toBeUndefined()

    const admitted = await acquireGitAdmission(local())
    process.env.QUIRKY_GIT_ADMISSION_DISABLED = '1'
    admitted.release()
    expect(_gitAdmissionSnapshotForTests().budgets.general).toEqual({
      baseUsed: 0,
      headroomUsed: 0
    })
  })

  it('publishes monotonic grant and release events with cap metadata', async () => {
    const events: GitAdmissionEvent[] = []
    const scheduler = new GitAdmissionScheduler({
      generalCap: 1,
      generalHeadroom: 1,
      onAdmissionEvent: (event) => events.push(event)
    })
    const background = await scheduler.acquire({
      ...local('background'),
      cwd: '/repo'
    })
    const interactive = await scheduler.acquire({
      ...local('interactive'),
      cwd: '/repo'
    })
    background.release()
    interactive.release()

    expect(events.map(({ sequence, phase, slotKind }) => [sequence, phase, slotKind])).toEqual([
      [0, 'grant', 'base'],
      [1, 'grant', 'headroom'],
      [2, 'release', 'base'],
      [3, 'release', 'headroom']
    ])
    expect(events[1]).toMatchObject({
      tier: 'interactive',
      admissionClass: 'general',
      queued: 0
    })
    expect(events[1]?.budgets).toEqual(
      expect.arrayContaining([
        {
          key: 'general',
          baseCapacity: 1,
          headroomCapacity: 1,
          baseUsed: 1,
          headroomUsed: 1
        }
      ])
    )
  })
})
