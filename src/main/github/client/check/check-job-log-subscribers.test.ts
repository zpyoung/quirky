import {
  spawnMock,
  signalMock,
  forceMock,
  children,
  spawnChild,
  endpointOf,
  installFakeProcessHooks,
  completedJobsPayload
} from './check-process-fixture'
import type { ChildProcess } from 'node:child_process'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { completeFakeSpawn } from '../../../../shared/__fixtures__/fake-spawned-child'
import { attachLogFixture, failedLogJob } from './check-job-log-test-fixture'
import { prCheckLogTailCache } from './check-job-log-tails'
import { createCheckDetailsAdmissionLifetime } from './check-details-admission-lifetime'
import { getPRCheckDetails } from './get-pr-check-details'
import { resolveGhAccountToken } from '../../gh-account-token'
import { getGhMultiAccountCapability } from '../../gh-capability-state'

const { resolverMock } = vi.hoisted(() => ({ resolverMock: vi.fn() }))
vi.mock('../../github-api-repository', () => ({ resolveGitHubRepoExecution: resolverMock }))
installFakeProcessHooks()

const attachOne = (settings?: Parameters<typeof attachLogFixture>[1]) =>
  attachLogFixture([failedLogJob()], settings)

describe('independent readers and positively closed retirement', () => {
  beforeEach(() => {
    resolverMock.mockReset().mockResolvedValue({
      ownerRepo: { owner: 'acme', repo: 'widgets' },
      ghOptions: { cwd: '/folder', env: { GH_TOKEN: 'fixture-token' } }
    })
  })
  it.each(['creator', 'follower'])(
    'cancels the %s alone without stopping the remaining reader',
    async (who) => {
      const creator = new AbortController(),
        follower = new AbortController()
      const first = [failedLogJob()],
        second = [failedLogJob()]
      const release = vi.fn(),
        gate = createCheckDetailsAdmissionLifetime(release)
      const a = attachLogFixture(first, { controller: creator, retainUntil: gate.retainUntil })
      const b = attachLogFixture(second, { controller: follower })
      const cancelled = who === 'creator' ? a : b
      const remaining = who === 'creator' ? b : a
      const expected = expect(cancelled).rejects.toMatchObject({ name: 'AbortError' })
      await vi.advanceTimersByTimeAsync(0)
      expect(children).toHaveLength(1)
      ;(who === 'creator' ? creator : follower).abort('private reason')
      await expected
      gate.finish()
      expect(release).not.toHaveBeenCalled()
      expect(signalMock).not.toHaveBeenCalled()
      completeFakeSpawn(children[0], { stdout: 'Error: surviving reader' })
      await remaining
      await vi.advanceTimersByTimeAsync(0)
      expect(release).toHaveBeenCalledOnce()
      expect((who === 'creator' ? first : second)[0]).toMatchObject({
        logState: 'not_requested',
        logTail: null
      })
      expect((who === 'creator' ? second : first)[0]).toMatchObject({
        logState: 'available',
        logTail: 'Error: surviving reader'
      })
      expect(prCheckLogTailCache.size).toBe(1)
    }
  )
  it('keeps a last-detach tombstone through unverified grace, then replaces only after close', async () => {
    const creator = new AbortController(),
      follower = new AbortController()
    const a = attachOne({ controller: creator }).catch(() => {})
    const b = attachOne({ controller: follower }).catch(() => {})
    await vi.advanceTimersByTimeAsync(0)
    creator.abort()
    follower.abort()
    await Promise.all([a, b])
    const replacementJobs = [failedLogJob()]
    const replacement = attachLogFixture(replacementJobs)
    await vi.advanceTimersByTimeAsync(12_000)
    expect(children).toHaveLength(1)
    expect(prCheckLogTailCache.size).toBe(0)
    children[0].emit('close', null, 'SIGKILL')
    await vi.advanceTimersByTimeAsync(0)
    expect(children).toHaveLength(2)
    children[0].emit('close', null, 'SIGKILL')
    const joiner = attachOne()
    await vi.advanceTimersByTimeAsync(0)
    expect(children).toHaveLength(2)
    completeFakeSpawn(children[1], { stdout: 'replacement' })
    await Promise.all([replacement, joiner])
    expect(replacementJobs[0].logTail).toBe('replacement')
  })
  it('bounds retiring joiners by their own deadline and does not start background replacements', async () => {
    const creator = new AbortController()
    const initial = attachOne({ controller: creator }).catch(() => {})
    await vi.advanceTimersByTimeAsync(0)
    creator.abort()
    await initial
    const jobs = [failedLogJob()]
    const deadlineJoin = attachLogFixture(jobs, { deadlineAt: Date.now() + 50 })
    const rejection = expect(deadlineJoin).rejects.toMatchObject({ name: 'AbortError' })
    await vi.advanceTimersByTimeAsync(50)
    await rejection
    expect(jobs[0]).toMatchObject({ logState: 'not_requested', logTail: null })
    const aborted = new AbortController()
    aborted.abort()
    await expect(attachOne({ controller: aborted })).rejects.toMatchObject({ name: 'AbortError' })
    children[0].emit('close', null, 'SIGKILL')
    await vi.advanceTimersByTimeAsync(0)
    expect(children).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(12_000)
  })
  it('rejects an already-aborted joiner and cleans reader listeners without affecting work', async () => {
    const creator = new AbortController(),
      follower = new AbortController()
    const add = vi.spyOn(follower.signal, 'addEventListener'),
      remove = vi.spyOn(follower.signal, 'removeEventListener')
    const first = attachOne({ controller: creator })
    const second = attachOne({ controller: follower }).catch(() => {})
    await vi.advanceTimersByTimeAsync(0)
    follower.abort()
    await second
    const before = children.length
    await expect(attachOne({ controller: follower })).rejects.toMatchObject({ name: 'AbortError' })
    expect(children).toHaveLength(before)
    expect(remove.mock.calls.filter((call) => call[0] === 'abort').length).toBe(
      add.mock.calls.filter((call) => call[0] === 'abort').length
    )
    completeFakeSpawn(children[0], { stdout: 'ok' })
    await first
  })
  it('natural completion racing with last abort neither mutates nor caches canceled output', async () => {
    const controller = new AbortController(),
      jobs = [failedLogJob()]
    const result = attachLogFixture(jobs, { controller })
    const rejection = expect(result).rejects.toMatchObject({ name: 'AbortError' })
    await vi.advanceTimersByTimeAsync(0)
    completeFakeSpawn(children[0], { stdout: 'late result' })
    controller.abort()
    await rejection
    await vi.advanceTimersByTimeAsync(0)
    expect(prCheckLogTailCache.size).toBe(0)
    expect(jobs[0]).toMatchObject({ logState: 'not_requested', logTail: null })
  })
  it('an earlier follower deadline departs independently; a later follower cannot extend shared work', async () => {
    const first = attachOne({ deadlineAt: Date.now() + 1000 })
    const firstReject = expect(first).rejects.toMatchObject({ name: 'AbortError' })
    const earlier = attachOne({ deadlineAt: Date.now() + 100 })
    const earlierReject = expect(earlier).rejects.toMatchObject({ name: 'AbortError' })
    const laterJobs = [failedLogJob()]
    const later = attachLogFixture(laterJobs, { deadlineAt: Date.now() + 2000 })
    await vi.advanceTimersByTimeAsync(100)
    await earlierReject
    expect(signalMock).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(900)
    await firstReject
    await later
    expect(laterJobs[0]).toMatchObject({ logState: 'error', logTail: null })
    expect(children).toHaveLength(1)
    expect(prCheckLogTailCache.size).toBe(0)
  })
  it('four retained shared creators prevent a fifth admitted log at unverified grace', async () => {
    const logs: ChildProcess[] = []
    spawnMock.mockImplementation((_program, argv: string[]) => {
      const child = spawnChild()
      const endpoint = endpointOf(argv)
      if (endpoint.endsWith('/logs')) {
        logs.push(child)
      } else {
        const id = Number(endpoint.match(/runs\/(\d+)/)?.[1])
        queueMicrotask(() =>
          completeFakeSpawn(child, {
            stdout: completedJobsPayload(id)
          })
        )
      }
      return child
    })
    const controllers = Array.from({ length: 4 }, () => new AbortController())
    const requests = controllers.map((controller, i) =>
      getPRCheckDetails(
        '/folder',
        { workflowRunId: i + 1 },
        undefined,
        {},
        controller.signal
      ).catch(() => {})
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(logs).toHaveLength(4)
    const fifthController = new AbortController()
    const fifth = getPRCheckDetails(
      '/folder',
      { workflowRunId: 5 },
      undefined,
      {},
      fifthController.signal
    ).catch(() => {})
    for (const controller of controllers) {
      controller.abort()
    }
    await Promise.all(requests)
    await vi.advanceTimersByTimeAsync(12_000)
    expect(logs).toHaveLength(4)
    logs[0].emit('close', null, 'SIGKILL')
    await vi.advanceTimersByTimeAsync(0)
    expect(logs).toHaveLength(5)
    fifthController.abort()
    await fifth
  })
})

describe('shared log auth prerequisite retirement', () => {
  it('keeps the creator permit through signal-less help to token after every reader departs', async () => {
    const options = {
      cwd: '/folder',
      host: 'github.com',
      ghAccount: { host: 'github.com', user: 'Alice' },
      env: {}
    }
    const creator = new AbortController(),
      follower = new AbortController()
    const release = vi.fn(),
      gate = createCheckDetailsAdmissionLifetime(release)
    const a = attachOne({
      options,
      controller: creator,
      retainUntil: gate.retainUntil
    }).catch(() => {})
    const b = attachOne({ options, controller: follower }).catch(() => {})
    await vi.advanceTimersByTimeAsync(0)
    expect(children).toHaveLength(1)
    expect(spawnMock.mock.calls[0][1]).toEqual(['auth', 'token', '--help'])
    creator.abort()
    follower.abort()
    await Promise.all([a, b])
    gate.finish()
    expect(release).not.toHaveBeenCalled()
    completeFakeSpawn(children[0], { stdout: '--user' })
    await vi.advanceTimersByTimeAsync(0)
    expect(children).toHaveLength(2)
    expect(spawnMock.mock.calls[1][1]).toContain('Alice')
    children[1].emit('error', new Error('private token capture'))
    await vi.advanceTimersByTimeAsync(0)
    expect(release).not.toHaveBeenCalled()
    children[1].emit('close', 1, null)
    await vi.advanceTimersByTimeAsync(0)
    expect(release).toHaveBeenCalledOnce()
    expect(spawnMock.mock.calls.filter((call) => call[1][0] === 'api')).toHaveLength(0)
    expect(prCheckLogTailCache.size).toBe(0)
  })

  it('adopts an untracked pending help lifetime even after its result fails before close', async () => {
    const target = { cwd: '/folder' }
    const nowMs = Date.now()
    const untracked = getGhMultiAccountCapability(target, nowMs)
    await vi.advanceTimersByTimeAsync(0)
    expect(children).toHaveLength(1)
    const independent = getGhMultiAccountCapability(target, nowMs)
    const controller = new AbortController()
    const release = vi.fn()
    const gate = createCheckDetailsAdmissionLifetime(release)
    const jobs = [failedLogJob()]
    const result = attachLogFixture(jobs, {
      options: { ...target, ghAccount: { host: 'github.com', user: 'Alice' }, env: {} },
      controller,
      retainUntil: gate.retainUntil
    })
    const rejected = expect(result).rejects.toMatchObject({ name: 'AbortError' })
    await vi.advanceTimersByTimeAsync(0)
    expect(children).toHaveLength(1)
    controller.abort()
    await rejected
    gate.finish()
    expect(release).not.toHaveBeenCalled()
    expect(children[0].kill).not.toHaveBeenCalled()
    children[0].emit('error', new Error('help delivery failed'))
    await expect(untracked).resolves.toBe('unknown')
    await expect(independent).resolves.toBe('unknown')
    await vi.advanceTimersByTimeAsync(0)
    expect(release).not.toHaveBeenCalled()
    expect(children).toHaveLength(1)
    children[0].emit('close', 1, null)
    await vi.advanceTimersByTimeAsync(0)
    expect(release).toHaveBeenCalledOnce()
    children[0].emit('close', 1, null)
    gate.finish()
    await vi.advanceTimersByTimeAsync(0)
    expect(release).toHaveBeenCalledOnce()
    expect(jobs[0]).toMatchObject({ logTail: null, logState: 'not_requested' })
    expect(prCheckLogTailCache.size).toBe(0)
    expect(signalMock).not.toHaveBeenCalled()
    expect(forceMock).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('retains a late tracked join through help to token without cancelling an independent auth reader', async () => {
    const target = { cwd: '/folder' }
    const nowMs = Date.now()
    const untracked = getGhMultiAccountCapability(target, nowMs)
    await vi.advanceTimersByTimeAsync(0)
    const independent = resolveGhAccountToken({ host: 'github.com', user: 'Bob' }, target, nowMs)
    const controller = new AbortController()
    const release = vi.fn()
    const gate = createCheckDetailsAdmissionLifetime(release)
    const jobs = [failedLogJob()]
    const result = attachLogFixture(jobs, {
      options: { ...target, ghAccount: { host: 'github.com', user: 'Alice' }, env: {} },
      controller,
      retainUntil: gate.retainUntil
    })
    const rejected = expect(result).rejects.toMatchObject({ name: 'AbortError' })
    await vi.advanceTimersByTimeAsync(0)
    expect(children).toHaveLength(1)
    expect(spawnMock.mock.calls[0][1]).toEqual(['auth', 'token', '--help'])
    controller.abort()
    await rejected
    gate.finish()
    expect(release).not.toHaveBeenCalled()
    completeFakeSpawn(children[0], { stdout: '--user' })
    await expect(untracked).resolves.toBe('supported')
    await vi.advanceTimersByTimeAsync(0)
    expect(children).toHaveLength(3)
    const aliceIndex = spawnMock.mock.calls.findIndex((call) => call[1].includes('Alice'))
    const bobIndex = spawnMock.mock.calls.findIndex((call) => call[1].includes('Bob'))
    expect(aliceIndex).toBeGreaterThan(0)
    expect(bobIndex).toBeGreaterThan(0)
    expect(release).not.toHaveBeenCalled()
    completeFakeSpawn(children[aliceIndex], { stdout: 'alice-fixture-token' })
    // Physical close alone cannot release before the token/API continuation seals.
    expect(release).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(0)
    expect(release).toHaveBeenCalledOnce()
    expect(children[bobIndex].kill).not.toHaveBeenCalled()
    completeFakeSpawn(children[bobIndex], { stdout: 'bob-fixture-token' })
    await expect(independent).resolves.toBe('bob-fixture-token')
    await vi.advanceTimersByTimeAsync(0)
    expect(spawnMock.mock.calls.filter((call) => call[1][0] === 'api')).toHaveLength(0)
    expect(jobs[0]).toMatchObject({ logTail: null, logState: 'not_requested' })
    expect(prCheckLogTailCache.size).toBe(0)
    expect(release).toHaveBeenCalledOnce()
    expect(signalMock).not.toHaveBeenCalled()
    expect(forceMock).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })
})
