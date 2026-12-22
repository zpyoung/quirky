import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { afterEach, beforeEach, expect, vi, type Mock } from 'vitest'
import {
  completeFakeSpawn,
  createFakeSpawnedChild
} from '../../../../shared/__fixtures__/fake-spawned-child'
import { clearGhAccountTokenCacheForTests } from '../../gh-account-token'
import { clearGhCapabilityStateForTests } from '../../gh-capability-state'
import { prCheckLogTailCache } from './check-job-log-tails'

const mocks = vi.hoisted(() => ({ spawn: vi.fn(), signal: vi.fn(), force: vi.fn() }))
vi.mock('node:child_process', async (original) => ({ ...(await original()), spawn: mocks.spawn }))
vi.mock('@quirky/process-host/process-tree-termination', () => ({
  signalProcessTree: mocks.signal,
  forceTerminateProcessTree: mocks.force
}))

export const spawnMock: Mock = mocks.spawn
export const signalMock: Mock = mocks.signal
export const forceMock: Mock = mocks.force
export const children: ChildProcess[] = []

/** A tracked child that stays open until the test closes it; `kill` never succeeds. */
export function spawnChild(): ChildProcess {
  const child = createFakeSpawnedChild(children.length + 100)
  child.kill = vi.fn(() => false)
  children.push(child)
  return child
}

/** Concurrency seen across the children `answerSpawns` creates. */
export const load = { active: 0, peak: 0 }

/** Every child closes on the next microtask with whatever `respond` returned at spawn time. */
export function answerSpawns(
  respond: (argv: string[], options: SpawnOptions) => Parameters<typeof completeFakeSpawn>[1]
): void {
  spawnMock.mockImplementation((_program: string, argv: string[], options: SpawnOptions) => {
    const child = createFakeSpawnedChild()
    children.push(child)
    load.active += 1
    load.peak = Math.max(load.peak, load.active)
    const completion = respond(argv, options)
    queueMicrotask(() => {
      load.active -= 1
      completeFakeSpawn(child, completion)
    })
    return child
  })
}

export function endpointOf(argv: string[]): string {
  return argv.find((arg) => arg.startsWith('repos/')) ?? ''
}

export function completedJobsPayload(id: number): string {
  const job = {
    id,
    name: 'job',
    status: 'completed',
    conclusion: 'failure',
    completed_at: 'done'
  }
  return JSON.stringify({ jobs: [job] })
}

/**
 * Fake timers, fake children and empty log/auth caches around every test. Afterwards each child is
 * closed, `drainMs` elapses and no timer may remain.
 */
export function installFakeProcessHooks({ drainMs = 15_000, drained = (): void => {} } = {}): void {
  beforeEach(() => {
    vi.useFakeTimers()
    children.length = 0
    load.active = 0
    load.peak = 0
    spawnMock.mockReset().mockImplementation(spawnChild)
    signalMock.mockReset().mockResolvedValue(false)
    forceMock.mockReset().mockResolvedValue(false)
    clearGhAccountTokenCacheForTests()
    clearGhCapabilityStateForTests()
    prCheckLogTailCache.clear()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(async () => {
    for (const child of children) {
      child.emit('close', 0, null)
    }
    await vi.advanceTimersByTimeAsync(drainMs)
    expect(vi.getTimerCount()).toBe(0)
    drained()
    vi.unstubAllEnvs()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })
}
