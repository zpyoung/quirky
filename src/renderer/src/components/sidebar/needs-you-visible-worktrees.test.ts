import { describe, expect, it } from 'vitest'
import { computeVisibleWorktreeIds } from './compute-visible-worktrees'
import type { Repo } from '../../../../shared/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host'
import { getWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'

const NOW = 10 * 24 * 60 * 60 * 1000

function makeWorktree(id: string, lastActivityAt: number): Worktree {
  return {
    id,
    repoId: 'repo1',
    path: `/tmp/${id}`,
    head: 'abc123',
    branch: 'refs/heads/main',
    isBare: false,
    isMainWorktree: false,
    displayName: id,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt
  }
}

const repo: Repo = {
  id: 'repo1',
  path: '/repo1',
  displayName: 'Repo 1',
  badgeColor: '#000',
  addedAt: 0
}

type VisibleOptions = Parameters<typeof computeVisibleWorktreeIds>[2]

function options(overrides: Partial<VisibleOptions>): VisibleOptions {
  return {
    filterRepoIds: [],
    showSleepingWorkspaces: true,
    tabsByWorktree: {},
    ptyIdsByTabId: {},
    browserTabsByWorktree: {},
    worktreeIdsWithLiveAgent: new Set<string>(),
    hideDefaultBranchWorkspace: false,
    hideAutomationGeneratedWorkspaces: false,
    hideCliCreatedWorkspaces: false,
    hideDetachedHeadWorkspaces: false,
    hideWorkspacesFromOtherDevices: false,
    pairedDeviceIdsByEnvironment: new Map(),
    repoMap: new Map([[repo.id, repo]]),
    workspaceHostScope: 'all' as const,
    defaultHostId: LOCAL_EXECUTION_HOST_ID,
    worktreeLineageById: {},
    workspaceActivity: {
      workspaceActivityWindow: 'today' as const,
      workspaceActivityCustomDays: 7,
      lastVisitedAtByWorktreeId: {},
      workspaceActivityExitStamps: {},
      selectedWorkspaceId: null,
      selectedHostId: null,
      now: NOW
    },
    ...overrides
  }
}

describe('Needs you membership under the global activity window', () => {
  const stale = makeWorktree('stale', 1)
  const worktreesByRepo = { repo1: [stale] }

  it('hides a stale worktree outside Needs you', () => {
    expect(computeVisibleWorktreeIds(worktreesByRepo, ['stale'], options({}))).toEqual([])
  })

  it('shows every member of the Needs you set despite the activity window', () => {
    const members = new Set([getWorktreeHostIdentity(stale)])
    expect(
      computeVisibleWorktreeIds(worktreesByRepo, ['stale'], options({ onlyWorktreeKeys: members }))
    ).toEqual(['stale'])
  })
})
