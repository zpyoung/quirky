import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  runBeforeWorktreeRemovalHook,
  setBeforeWorktreeRemovalHook
} from './before-worktree-removal-hook'

const ARGS = { worktreeId: 'repo::/w/web', hostId: 'local', path: '/w/web' }

describe('before-worktree-removal hook', () => {
  afterEach(() => {
    setBeforeWorktreeRemovalHook(null)
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('does nothing until a hook is installed', async () => {
    await expect(runBeforeWorktreeRemovalHook(ARGS)).resolves.toBeUndefined()
  })

  it('finishes the hook before it resolves, so the deletion that follows sees its work', async () => {
    const order: string[] = []
    setBeforeWorktreeRemovalHook(async (args) => {
      await new Promise((resolve) => setTimeout(resolve, 5))
      order.push(`hook:${args.worktreeId}`)
    })

    await runBeforeWorktreeRemovalHook(ARGS)
    order.push('deleted')

    expect(order).toEqual(['hook:repo::/w/web', 'deleted'])
  })

  it('stops waiting on a hook that never answers', async () => {
    vi.useFakeTimers()
    setBeforeWorktreeRemovalHook(() => new Promise<void>(() => {}))
    let resolved = false

    const running = runBeforeWorktreeRemovalHook(ARGS, 3_000).then(() => {
      resolved = true
    })
    await vi.advanceTimersByTimeAsync(2_999)
    expect(resolved).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await running

    expect(resolved).toBe(true)
  })

  it('logs and swallows a hook that throws', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    setBeforeWorktreeRemovalHook(() => Promise.reject(new Error('boom')))

    await expect(runBeforeWorktreeRemovalHook(ARGS)).resolves.toBeUndefined()

    expect(warn).toHaveBeenCalled()
  })
})
