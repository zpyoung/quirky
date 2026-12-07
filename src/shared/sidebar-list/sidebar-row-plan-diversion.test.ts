import { describe, expect, it } from 'vitest'
import { planSidebarRows, type SidebarRowPlanInputs } from './sidebar-row-plan'
import { cloneDefaultWorkspaceStatuses } from '../workspace-statuses'
import { LOCAL_EXECUTION_HOST_ID } from '../execution-host'
import { getPinnedWorktreeDisplayPolicy } from './row-types'
import type { Row } from './row-types'
import { folderWorkspaceKey, worktreeWorkspaceKey } from '../workspace-scope'
import type { FolderWorkspace } from '../folder-workspace-types'
import type { ProjectGroup } from '../project-group-types'
import type { Repo } from '../repo-types'
import type { Worktree } from '../worktree/types'

const repo: Repo = {
  id: 'repo-1',
  path: '/tmp/quirky',
  displayName: 'quirky',
  badgeColor: '#000000',
  addedAt: 0
}
const repoMap = new Map([[repo.id, repo]])

const worktree: Worktree = {
  id: 'wt-1',
  repoId: repo.id,
  path: '/tmp/quirky-feature',
  branch: 'refs/heads/feature/one',
  head: 'abc123',
  isBare: false,
  isMainWorktree: false,
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  isArchived: false,
  comment: '',
  isUnread: false,
  isPinned: false,
  displayName: 'feature/one',
  sortOrder: 0,
  lastActivityAt: 0
}

const GROUP: ProjectGroup = {
  id: 'group-1',
  name: 'Group',
  parentPath: '/tmp/parent',
  parentGroupId: null,
  createdFrom: 'folder-scan',
  tabOrder: 0,
  isCollapsed: false,
  color: null,
  createdAt: 1,
  updatedAt: 1
}

const folder: FolderWorkspace = {
  id: 'fw-1',
  projectGroupId: GROUP.id,
  name: 'Folder workspace',
  folderPath: '/tmp/parent',
  linkedTask: null,
  comment: '',
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 1,
  lastActivityAt: 1,
  createdAt: 1,
  updatedAt: 1,
  workspaceStatus: 'in-progress'
}

const second: Worktree = { ...worktree, id: 'wt-2', path: '/tmp/quirky-2', displayName: 'second' }

function render(extra: Partial<SidebarRowPlanInputs> = {}): Row[] {
  const worktrees = [worktree, second]
  return planSidebarRows({
    groupBy: 'repo',
    worktrees,
    repoMap,
    prGroupOf: () => 'in-progress',
    workspaceStatuses: cloneDefaultWorkspaceStatuses(),
    projectOrderBy: 'manual',
    lineageById: {},
    worktreeMap: new Map(worktrees.map((entry) => [entry.id, entry])),
    nestLineage: false,
    projectGroups: [],
    placeholderRepoIds: new Set(),
    importedWorktreesByRepo: new Map(),
    newExternalWorktreesInboxByRepo: new Map(),
    pendingCreations: [],
    folderWorkspaces: [folder],
    defaultHostId: LOCAL_EXECUTION_HOST_ID,
    pinnedDisplayPolicy: getPinnedWorktreeDisplayPolicy(undefined),
    filterRepoIds: [],
    ...extra
  }).render(new Set())
}

function rowWorktreeIds(rows: Row[]): string[] {
  return rows.flatMap((row) => (row.type === 'item' ? [row.worktree.id] : []))
}

describe('planSidebarRows divertedWorkspaceKeys', () => {
  it('drops a diverted worktree but keeps its repo group and other worktrees', () => {
    const rows = render({ divertedWorkspaceKeys: new Set([worktreeWorkspaceKey(worktree.id)]) })
    expect(rowWorktreeIds(rows)).toEqual([second.id])
    expect(rows.some((row) => row.type === 'header' && row.repo?.id === repo.id)).toBe(true)
  })

  it('drops a diverted folder workspace', () => {
    const withFolder = render({
      groupBy: 'none',
      projectGroups: [GROUP]
    })
    const diverted = render({
      groupBy: 'none',
      projectGroups: [GROUP],
      divertedWorkspaceKeys: new Set([folderWorkspaceKey(folder.id)])
    })
    expect(withFolder.some((row) => row.type === 'folder-workspace')).toBe(true)
    expect(diverted.some((row) => row.type === 'folder-workspace')).toBe(false)
  })

  it('matches the no-input output for an empty set', () => {
    expect(render({ divertedWorkspaceKeys: new Set() })).toEqual(render())
  })
})

describe('planSidebarRows avatar home', () => {
  const avatarGroup: ProjectGroup = {
    ...GROUP,
    id: 'avatar-group',
    name: 'Avatar',
    parentPath: '/profile/fork-avatar'
  }
  const avatarFolder: FolderWorkspace = {
    ...folder,
    id: 'avatar-home',
    projectGroupId: avatarGroup.id,
    name: 'Avatar',
    folderPath: '/profile/fork-avatar/home'
  }

  it('drops the avatar home folder and its group header, keeping other groups', () => {
    const rows = render({
      projectGroups: [avatarGroup, GROUP],
      folderWorkspaces: [avatarFolder, folder]
    })
    const folderIds = rows.flatMap((row) => (row.type === 'folder-workspace' ? [row] : []))
    expect(folderIds).toHaveLength(1)
    const headerLabels = rows.flatMap((row) => (row.type === 'header' ? [row.label] : []))
    expect(headerLabels).toContain(GROUP.name)
    expect(headerLabels).not.toContain(avatarGroup.name)
  })
})
