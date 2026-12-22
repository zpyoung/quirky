import { mountHook } from '../test-support/mounted-react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorktreeShowResolution } from '../worktree/worktree-show-resolution'
import { isSyntheticWorkspaceRoute } from './synthetic-workspace-route'
import {
  shouldBounceMissingWorktree,
  useMissingWorktreeBounce
} from './use-missing-worktree-bounce'

describe('shouldBounceMissingWorktree', () => {
  it('bounces only a host-proven missing worktree', () => {
    expect(shouldBounceMissingWorktree('repo::wt', 'missing')).toBe(true)
    expect(shouldBounceMissingWorktree('repo::wt', 'unknown')).toBe(false)
    expect(shouldBounceMissingWorktree('repo::wt', 'present')).toBe(false)
  })

  it('never bounces synthetic routes the host cannot resolve', () => {
    expect(isSyntheticWorkspaceRoute('folder:/Users/x/dir')).toBe(true)
    expect(shouldBounceMissingWorktree('folder:/Users/x/dir', 'missing')).toBe(false)
    expect(shouldBounceMissingWorktree('global-floating-terminal', 'missing')).toBe(false)
  })
})

describe('useMissingWorktreeBounce', () => {
  const bounce = vi.fn()

  beforeEach(() => {
    bounce.mockReset()
  })

  type Route = { worktreeId: string; resolution: WorktreeShowResolution }
  const mount = (initial: Route) =>
    mountHook<Route, void>(
      (route) => useMissingWorktreeBounce({ hostId: 'host-1', ...route, bounce }),
      initial
    )

  it('bounces exactly once per worktree even across re-renders', () => {
    const hook = mount({ worktreeId: 'repo::wt', resolution: 'unknown' })
    expect(bounce).not.toHaveBeenCalled()

    hook.rerender({ worktreeId: 'repo::wt', resolution: 'missing' })
    expect(bounce).toHaveBeenCalledExactlyOnceWith('host-1')

    // Navigation lands after the render, so the pre-unmount renders must not re-fire.
    hook.rerender({ worktreeId: 'repo::wt', resolution: 'missing' })
    expect(bounce).toHaveBeenCalledTimes(1)
  })

  it('re-arms for a different worktree on the reused screen', () => {
    const hook = mount({ worktreeId: 'repo::wt-1', resolution: 'missing' })
    expect(bounce).toHaveBeenCalledTimes(1)

    hook.rerender({ worktreeId: 'repo::wt-2', resolution: 'unknown' })
    expect(bounce).toHaveBeenCalledTimes(1)
    hook.rerender({ worktreeId: 'repo::wt-2', resolution: 'missing' })
    expect(bounce).toHaveBeenCalledTimes(2)
  })
})
