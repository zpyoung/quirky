import { describe, expect, it, vi } from 'vitest'
import { QuirkyRuntimeService } from '../quirky-runtime-test-mocks.spec'
import { store, TEST_WORKTREE_ID } from '../quirky-runtime-test-fixtures.spec'
import { WORKTREE_CREATE_RESULT_TTL_MS } from '../quirky-runtime-core'

describe('QuirkyRuntimeService.dedupeWorktreeCreate', () => {
  it('coalesces concurrent creates that share a clientMutationId', async () => {
    const runtime = new QuirkyRuntimeService(store)
    let calls = 0
    const factory = (): Promise<{ worktree: { id: string } }> => {
      calls += 1
      return Promise.resolve({ worktree: { id: 'wt' } })
    }
    const [a, b] = await Promise.all([
      runtime.dedupeWorktreeCreate('id:r', 'key-1', factory),
      runtime.dedupeWorktreeCreate('id:r', 'key-1', factory)
    ])
    expect(calls).toBe(1)
    expect(a).toBe(b)
  })

  it('reuses a settled success for a retry whose response was lost in a cutover', async () => {
    const runtime = new QuirkyRuntimeService(store)
    let calls = 0
    const factory = (): Promise<{ worktree: { id: string } }> => {
      calls += 1
      return Promise.resolve({ worktree: { id: `wt-${calls}` } })
    }
    const first = await runtime.dedupeWorktreeCreate('id:r', 'key-1', factory)
    const retried = await runtime.dedupeWorktreeCreate('id:r', 'key-1', factory)
    expect(calls).toBe(1)
    expect(retried).toEqual(first)
  })

  it('makes a new worktree when the one a retry would get back was deleted', async () => {
    const live = new Set<string>()
    const meta = store.getWorktreeMeta(TEST_WORKTREE_ID)
    const runtime = new QuirkyRuntimeService({
      ...store,
      getWorktreeMeta: (id: string) => (live.has(id) ? meta : undefined)
    })
    let calls = 0
    const create = (): Promise<{ worktree: { id: string } }> =>
      runtime.dedupeWorktreeCreate(
        'id:r',
        'key-1',
        async () => {
          calls += 1
          live.add(`wt-${calls}`)
          return { worktree: { id: `wt-${calls}` } }
        },
        (result) => result.worktree
      )
    await create()
    expect((await create()).worktree.id).toBe('wt-1')

    live.delete('wt-1')
    const retried = await Promise.all([create(), create()])
    expect(retried.map((result) => result.worktree.id)).toEqual(['wt-2', 'wt-2'])
  })

  it('expires settled successes after the reconnect window', async () => {
    vi.useFakeTimers()
    try {
      const runtime = new QuirkyRuntimeService(store)
      let calls = 0
      const factory = (): Promise<{ n: number }> => Promise.resolve({ n: (calls += 1) })
      await runtime.dedupeWorktreeCreate('id:r', 'key-1', factory)
      await vi.advanceTimersByTimeAsync(WORKTREE_CREATE_RESULT_TTL_MS - 1)
      await runtime.dedupeWorktreeCreate('id:r', 'key-1', factory)
      expect(calls).toBe(1)

      await vi.advanceTimersByTimeAsync(1)
      await runtime.dedupeWorktreeCreate('id:r', 'key-1', factory)
      expect(calls).toBe(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('drops a failed create so a genuine retry starts fresh', async () => {
    const runtime = new QuirkyRuntimeService(store)
    let calls = 0
    const factory = (): Promise<never> => {
      calls += 1
      return Promise.reject(new Error(`boom-${calls}`))
    }
    await expect(runtime.dedupeWorktreeCreate('id:r', 'key-1', factory)).rejects.toThrow('boom-1')
    await expect(runtime.dedupeWorktreeCreate('id:r', 'key-1', factory)).rejects.toThrow('boom-2')
    expect(calls).toBe(2)
  })

  it('never dedupes across repos or when no clientMutationId is supplied', async () => {
    const runtime = new QuirkyRuntimeService(store)
    let calls = 0
    const factory = (): Promise<{ n: number }> => {
      calls += 1
      return Promise.resolve({ n: calls })
    }
    await runtime.dedupeWorktreeCreate('id:a', 'key-1', factory)
    await runtime.dedupeWorktreeCreate('id:b', 'key-1', factory)
    await runtime.dedupeWorktreeCreate('id:a', undefined, factory)
    await runtime.dedupeWorktreeCreate('id:a', undefined, factory)
    expect(calls).toBe(4)
  })
})
