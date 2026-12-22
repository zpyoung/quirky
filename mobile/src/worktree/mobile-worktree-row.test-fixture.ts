import type { Worktree } from './workspace-list-types'

/** A list row with every required field filled, so a case names only what it is about. */
export function mobileWorktree(overrides: Partial<Worktree> = {}): Worktree {
  return {
    worktreeId: 'repo-1::/tmp/quirky/worktrees/feature',
    repoId: 'repo-1',
    repo: 'quirky',
    branch: 'feature/mobile-parity',
    displayName: 'feature',
    path: '/tmp/quirky/worktrees/feature',
    liveTerminalCount: 0,
    hasAttachedPty: false,
    unread: false,
    isPinned: false,
    linkedPR: null,
    ...overrides
  }
}
