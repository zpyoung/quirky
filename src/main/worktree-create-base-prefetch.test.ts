import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getBaseRefDefault: vi.fn(),
  gitExecFileAsync: vi.fn(),
  resolveRemoteTrackingBase: vi.fn(),
  hasRemoteTrackingRef: vi.fn(),
  getOrStartRemoteTrackingBaseRefresh: vi.fn(),
  fetchRemoteWithCache: vi.fn()
}))

vi.mock('./git/repo', () => ({ getBaseRefDefault: mocks.getBaseRefDefault }))
vi.mock('./git/runner', () => ({ gitExecFileAsync: mocks.gitExecFileAsync }))

import { prefetchWorktreeCreateBase } from './worktree-create-base-prefetch'

const repo = {
  id: 'repo-1',
  path: '/workspace/repo',
  displayName: 'repo',
  badgeColor: '#000000',
  addedAt: 0
}

function runtime() {
  return {
    resolveRemoteTrackingBase: mocks.resolveRemoteTrackingBase,
    hasRemoteTrackingRef: mocks.hasRemoteTrackingRef,
    getOrStartRemoteTrackingBaseRefresh: mocks.getOrStartRemoteTrackingBaseRefresh,
    fetchRemoteWithCache: mocks.fetchRemoteWithCache
  }
}

/** Resolve only the named refs/objects; every other rev-parse answers "absent". */
function resolveOnly(present: string[]): void {
  mocks.gitExecFileAsync.mockImplementation(async (args: string[]) => {
    const rev = args.at(-1)?.replace('^{commit}', '') ?? ''
    return present.includes(rev)
      ? { stdout: `${'f'.repeat(40)}\n`, stderr: '' }
      : { stdout: '', stderr: '' }
  })
}

function revParse(ref: string): string[] {
  return ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) {
    mock.mockReset()
  }
  mocks.getBaseRefDefault.mockResolvedValue('origin/main')
  resolveOnly([])
  mocks.resolveRemoteTrackingBase.mockResolvedValue(null)
  mocks.hasRemoteTrackingRef.mockResolvedValue(false)
  mocks.getOrStartRemoteTrackingBaseRefresh.mockResolvedValue({ ok: true })
  mocks.fetchRemoteWithCache.mockResolvedValue(undefined)
})

describe('prefetchWorktreeCreateBase git probes', () => {
  it('probes the repo with nothing but its cwd', async () => {
    await expect(
      prefetchWorktreeCreateBase({
        repo,
        baseBranch: 'feature/topic',
        runtime: runtime()
      })
    ).resolves.toBe('feature/topic')

    expect(mocks.gitExecFileAsync).toHaveBeenCalledWith(revParse('refs/remotes/feature/topic'), {
      cwd: repo.path
    })
    for (const call of mocks.gitExecFileAsync.mock.calls) {
      expect(call[1]).toEqual({ cwd: repo.path })
    }
    // Runtime calls pass no options so repos stay on the runtime's own defaults.
    expect(mocks.resolveRemoteTrackingBase).toHaveBeenCalledWith(repo.path, 'feature/topic')
    expect(mocks.fetchRemoteWithCache).toHaveBeenCalledWith(repo.path, 'origin')
  })

  it('does not resolve a local base for SSH repos', async () => {
    const prepareCheckout = vi.fn()

    await expect(
      prefetchWorktreeCreateBase({
        repo: { ...repo, connectionId: 'conn-1' },
        prepareCheckout,
        baseBranch: 'origin/main',
        runtime: runtime()
      })
    ).resolves.toBeUndefined()

    expect(mocks.gitExecFileAsync).not.toHaveBeenCalled()
    expect(mocks.resolveRemoteTrackingBase).not.toHaveBeenCalled()
    expect(prepareCheckout).not.toHaveBeenCalled()
  })
})

describe('checkout and refresh overlap', () => {
  it('starts one checkout with a shared refresh barrier before fetch settles', async () => {
    const base = {
      remote: 'origin',
      branch: 'main',
      ref: 'refs/remotes/origin/main',
      base: 'origin/main'
    }
    mocks.resolveRemoteTrackingBase.mockResolvedValue(base)
    mocks.hasRemoteTrackingRef.mockResolvedValue(true)
    let release!: () => void
    mocks.getOrStartRemoteTrackingBaseRefresh.mockImplementation(
      () =>
        new Promise<{ ok: boolean }>((resolve) => {
          release = () => resolve({ ok: true })
        })
    )
    let materialized = false
    const prepareCheckout = vi.fn(async (_base: string, beforeMaterialization?: Promise<void>) => {
      await beforeMaterialization
      materialized = true
    })
    let settled = false
    const result = prefetchWorktreeCreateBase({
      repo,
      baseBranch: 'origin/main',
      runtime: runtime(),
      prepareCheckout
    }).finally(() => {
      settled = true
    })
    await vi.waitFor(() =>
      expect(prepareCheckout).toHaveBeenCalledWith('origin/main', expect.any(Promise))
    )
    expect(settled).toBe(false)
    expect(materialized).toBe(false)
    expect(mocks.getOrStartRemoteTrackingBaseRefresh).toHaveBeenCalledOnce()
    release()
    await expect(result).resolves.toBe('origin/main')
    expect(materialized).toBe(true)
    expect(prepareCheckout).toHaveBeenCalledOnce()
  })

  it('waits for refresh when the selected base is not local', async () => {
    mocks.resolveRemoteTrackingBase.mockResolvedValue({
      remote: 'origin',
      branch: 'main',
      ref: 'refs/remotes/origin/main',
      base: 'origin/main'
    })
    let release!: () => void
    mocks.getOrStartRemoteTrackingBaseRefresh.mockImplementation(
      () =>
        new Promise<{ ok: boolean }>((resolve) => {
          release = () => resolve({ ok: true })
        })
    )
    const prepareCheckout = vi.fn().mockResolvedValue(undefined)
    const result = prefetchWorktreeCreateBase({
      repo,
      baseBranch: 'origin/main',
      runtime: runtime(),
      prepareCheckout
    })
    await vi.waitFor(() =>
      expect(mocks.getOrStartRemoteTrackingBaseRefresh).toHaveBeenCalledTimes(1)
    )
    expect(prepareCheckout).not.toHaveBeenCalled()
    release()
    await result
    expect(prepareCheckout).toHaveBeenCalledTimes(1)
  })

  it('does not fail a successful refresh because preparation fails', async () => {
    mocks.resolveRemoteTrackingBase.mockResolvedValue({
      remote: 'origin',
      branch: 'main',
      ref: 'refs/remotes/origin/main',
      base: 'origin/main'
    })
    mocks.hasRemoteTrackingRef.mockResolvedValue(true)
    const prepareCheckout = vi.fn().mockRejectedValue(new Error('checkout failed'))
    await expect(
      prefetchWorktreeCreateBase({
        repo,
        baseBranch: 'origin/main',
        runtime: runtime(),
        prepareCheckout
      })
    ).resolves.toBe('origin/main')
    expect(prepareCheckout).toHaveBeenCalledTimes(1)
  })

  it('settles preparation before propagating refresh failure', async () => {
    mocks.resolveRemoteTrackingBase.mockResolvedValue({
      remote: 'origin',
      branch: 'main',
      ref: 'refs/remotes/origin/main',
      base: 'origin/main'
    })
    mocks.hasRemoteTrackingRef.mockResolvedValue(true)
    const error = new Error('refresh failed')
    mocks.getOrStartRemoteTrackingBaseRefresh.mockRejectedValue(error)
    let release!: () => void
    const prepareCheckout = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve
        })
    )
    let settled = false
    const result = prefetchWorktreeCreateBase({
      repo,
      baseBranch: 'origin/main',
      runtime: runtime(),
      prepareCheckout
    }).finally(() => {
      settled = true
    })
    const assertion = expect(result).rejects.toBe(error)
    await vi.waitFor(() => expect(prepareCheckout).toHaveBeenCalledTimes(1))
    expect(settled).toBe(false)
    release()
    await assertion
  })

  it('settles the materialization barrier on fetch failure without hiding the fetch error', async () => {
    mocks.resolveRemoteTrackingBase.mockResolvedValue({
      remote: 'origin',
      branch: 'main',
      ref: 'refs/remotes/origin/main',
      base: 'origin/main'
    })
    mocks.hasRemoteTrackingRef.mockResolvedValue(true)
    const error = new Error('offline')
    mocks.getOrStartRemoteTrackingBaseRefresh.mockRejectedValue(error)
    let materialized = false
    const prepareCheckout = vi.fn(async (_base: string, beforeMaterialization?: Promise<void>) => {
      await beforeMaterialization
      materialized = true
    })
    await expect(
      prefetchWorktreeCreateBase({
        repo,
        baseBranch: 'origin/main',
        runtime: runtime(),
        prepareCheckout
      })
    ).rejects.toBe(error)
    expect(materialized).toBe(true)
    expect(prepareCheckout).toHaveBeenCalledOnce()
    expect(mocks.getOrStartRemoteTrackingBaseRefresh).toHaveBeenCalledOnce()
  })
})

it('does not prepare folder repositories', async () => {
  const prepareCheckout = vi.fn()
  await expect(
    prefetchWorktreeCreateBase({
      repo: { ...repo, kind: 'folder' },
      runtime: runtime(),
      prepareCheckout
    })
  ).resolves.toBeUndefined()
  expect(prepareCheckout).not.toHaveBeenCalled()
  expect(mocks.gitExecFileAsync).not.toHaveBeenCalled()
})
