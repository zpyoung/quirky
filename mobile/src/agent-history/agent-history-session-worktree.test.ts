import { describe, expect, it } from 'vitest'
import type { AiVaultSession } from '../../../src/shared/ai-vault-types'
import type { Worktree } from '../worktree/workspace-list-types'
import {
  canResumeInMobileSessionWorktree,
  resolveMobileAgentHistorySessionWorktree
} from './agent-history-session-worktree'

function session(cwd: string | null): Pick<AiVaultSession, 'cwd'> {
  return { cwd }
}

function worktree(overrides: Partial<Worktree> & { worktreeId: string; path: string }): Worktree {
  return {
    repoId: 'repo-1',
    repo: 'quirky',
    branch: 'main',
    displayName: overrides.worktreeId,
    liveTerminalCount: 0,
    hasAttachedPty: false,
    unread: false,
    isPinned: false,
    linkedPR: null,
    ...overrides
  }
}

const app = (worktreeId: string, extra: Partial<Worktree> = {}) =>
  worktree({ worktreeId, path: '/Users/ada/repo/app', ...extra })

describe('resolveMobileAgentHistorySessionWorktree', () => {
  it.each([
    {
      title: 'matches the active worktree when session cwd is inside it',
      cwd: '/Users/ada/repo/app/src',
      worktrees: [app('wt-1')],
      activeWorktreeId: 'wt-1',
      expected: { status: 'current', worktreeId: 'wt-1' }
    },
    {
      title: 'prefers the longest active path match',
      cwd: '/Users/ada/repo/app/packages/mobile',
      worktrees: [worktree({ worktreeId: 'root', path: '/Users/ada/repo' }), app('app')],
      activeWorktreeId: 'root',
      expected: { status: 'active', worktreeId: 'app' }
    },
    {
      title: 'matches WSL UNC worktree paths against Linux transcript paths',
      cwd: '/home/ada/repo/app',
      worktrees: [
        worktree({ worktreeId: 'wsl', path: '\\\\wsl.localhost\\Ubuntu\\home\\ada\\repo' })
      ],
      activeWorktreeId: 'wsl',
      expected: { status: 'current', worktreeId: 'wsl' }
    }
  ])('$title', ({ cwd, worktrees, activeWorktreeId, expected }) => {
    const resolved = resolveMobileAgentHistorySessionWorktree({
      session: session(cwd),
      worktrees,
      activeWorktreeId
    })
    expect(resolved).toMatchObject(expected)
  })

  it('marks archived worktrees as unavailable for resume', () => {
    const resolved = resolveMobileAgentHistorySessionWorktree({
      session: session('/Users/ada/repo/app'),
      worktrees: [app('archived', { isArchived: true })],
      activeWorktreeId: 'other'
    })
    expect(resolved).toMatchObject({ status: 'archived', worktreeId: 'archived' })
    expect(canResumeInMobileSessionWorktree(resolved)).toBe(false)
  })

  it('returns null when the session cwd has no active worktree match', () => {
    expect(
      resolveMobileAgentHistorySessionWorktree({
        session: session('/Users/ada/missing'),
        worktrees: [app('wt-1')],
        activeWorktreeId: 'wt-1'
      })
    ).toBeNull()
  })
})
