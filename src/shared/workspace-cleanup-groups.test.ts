import { describe, expect, it } from 'vitest'
import type { WorkspaceCleanupCandidate } from './workspace-cleanup'
import { getWorkspaceCleanupGroup } from './workspace-cleanup-groups'

function makeCandidate(
  overrides: Partial<Pick<WorkspaceCleanupCandidate, 'blockers' | 'git'>> = {}
): Pick<WorkspaceCleanupCandidate, 'blockers' | 'git'> {
  return {
    blockers: [],
    git: {
      clean: true,
      dirtyFileCount: 0,
      upstreamAhead: 0,
      upstreamBehind: 0,
      checkedAt: 1,
      removalReceipt: 'reviewed-checkout',
      unpushedCommitCount: 0
    },
    ...overrides
  }
}

describe('getWorkspaceCleanupGroup', () => {
  it('classifies clean landed candidates as nothing-local', () => {
    expect(getWorkspaceCleanupGroup(makeCandidate())).toBe('nothing-local')
  })

  it('classifies unqueued blockers including Quirky workstream and avatar holds as cannot-delete', () => {
    expect(getWorkspaceCleanupGroup(makeCandidate({ blockers: ['main-worktree'] }))).toBe(
      'cannot-delete'
    )
    expect(getWorkspaceCleanupGroup(makeCandidate({ blockers: ['folder-repo'] }))).toBe(
      'cannot-delete'
    )
    expect(getWorkspaceCleanupGroup(makeCandidate({ blockers: ['ssh-disconnected'] }))).toBe(
      'cannot-delete'
    )
    expect(getWorkspaceCleanupGroup(makeCandidate({ blockers: ['workstream-member'] }))).toBe(
      'cannot-delete'
    )
    expect(getWorkspaceCleanupGroup(makeCandidate({ blockers: ['avatar-held'] }))).toBe(
      'cannot-delete'
    )
  })

  it('only offers dirty or ignored-file rows for review when their commits are verified', () => {
    expect(
      getWorkspaceCleanupGroup(
        makeCandidate({
          blockers: ['dirty-files'],
          git: {
            clean: false,
            dirtyFileCount: 2,
            upstreamAhead: 0,
            upstreamBehind: 0,
            checkedAt: 1,
            removalReceipt: 'reviewed-checkout',
            unpushedCommitCount: 0
          }
        })
      )
    ).toBe('local-files')
    expect(getWorkspaceCleanupGroup(makeCandidate({ blockers: ['ignored-files'] }))).toBe(
      'local-files'
    )
    expect(
      getWorkspaceCleanupGroup(
        makeCandidate({
          blockers: ['git-status-error'],
          git: { clean: null, upstreamAhead: null, upstreamBehind: null, checkedAt: null }
        })
      )
    ).toBe('cannot-delete')
  })
})
