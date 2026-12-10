import { describe, expect, it, vi } from 'vitest'
import {
  clearWorktreeSleepIntent,
  forgetWorktreeSleepIntent,
  hasWorktreeSleepIntent,
  markWorktreeSleepIntent,
  onWorktreeSleepIntentCleared,
  requestWorktreeWake,
  withWorktreeSleepTeardown
} from './worktree-sleep-intent'

describe('workspace sleep intent', () => {
  it('remembers an explicit reopen during teardown without treating a late PTY bind as a wake', async () => {
    const id = 'worktree-reopened-during-teardown'
    const resumed = vi.fn()
    const teardown = Promise.withResolvers<void>()
    markWorktreeSleepIntent(id)
    onWorktreeSleepIntentCleared(id, resumed)
    const sleeping = withWorktreeSleepTeardown(id, () => teardown.promise)
    try {
      clearWorktreeSleepIntent(id)
      expect(hasWorktreeSleepIntent(id)).toBe(true)
      requestWorktreeWake(id)
      expect(resumed).not.toHaveBeenCalled()
      teardown.resolve()
      await sleeping
      expect(hasWorktreeSleepIntent(id)).toBe(false)
      expect(resumed).toHaveBeenCalledOnce()
    } finally {
      teardown.resolve()
      await sleeping
      forgetWorktreeSleepIntent(id)
    }
  })
})
