import { describe, expect, it } from 'vitest'
import type { FolderWorkspace } from '../../../../shared/folder-workspace-types'
import type { ProjectGroup } from '../../../../shared/project-group-types'
import type { Repo } from '../../../../shared/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'
import type { HostSectionRow } from '../../../../shared/sidebar-list/host-section-rows'
import { getViewSectionKey } from '../../../../shared/sidebar-list/group-keys'
import {
  getPreferredWorktreeRows,
  getRenderedWorktreesInSidebarOrder
} from './worktree-sidebar-row-preference'

const repo: Repo = {
  id: 'repo-1',
  path: '/repo-1',
  displayName: 'Repo 1',
  badgeColor: '#737373',
  addedAt: 1
}

function worktree(id: string, isPinned = false): Worktree {
  return {
    id,
    repoId: repo.id,
    path: `/repo-1/${id}`,
    displayName: id,
    branch: id,
    head: 'abc123',
    isBare: false,
    isMainWorktree: false,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned,
    sortOrder: 1,
    lastActivityAt: 1
  }
}

function item(workspace: Worktree, sectionKey: string): HostSectionRow {
  return {
    type: 'item',
    rowKey: `${sectionKey}:${workspace.id}`,
    sectionKey,
    worktree: workspace,
    repo,
    depth: 0,
    groupDepth: 0,
    isLastLineageChild: false,
    lineageChildCount: 0
  }
}

const projectGroup: ProjectGroup = {
  id: 'group-1',
  name: 'Group 1',
  parentPath: '/group-1',
  parentGroupId: null,
  createdFrom: 'folder-scan',
  tabOrder: 0,
  isCollapsed: false,
  color: null,
  createdAt: 1,
  updatedAt: 1
}

const folderWorkspace: FolderWorkspace = {
  id: 'folder-1',
  projectGroupId: projectGroup.id,
  name: 'Folder 1',
  folderPath: '/group-1/folder-1',
  linkedTask: null,
  comment: '',
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 1,
  lastActivityAt: 1,
  createdAt: 1,
  updatedAt: 1
}

describe('getRenderedWorktreesInSidebarOrder', () => {
  it('keeps folder workspaces in visual order while preferring natural pinned rows', () => {
    const pinned = worktree('pinned', true)
    const afterFolder = worktree('after-folder')
    const rows: HostSectionRow[] = [
      item(pinned, 'pinned'),
      {
        type: 'folder-workspace',
        key: 'folder-workspace:folder-1',
        folderWorkspace,
        projectGroup,
        depth: 0,
        groupDepth: 0
      },
      item(pinned, 'repo:repo-1'),
      item(afterFolder, 'repo:repo-1')
    ]

    expect(
      getRenderedWorktreesInSidebarOrder(rows, 'duplicate-in-groups').map(({ id }) => id)
    ).toEqual(['folder:folder-1', 'pinned', 'after-folder'])
  })

  const section = getViewSectionKey('urgent')
  function folder(sectionKey?: string): HostSectionRow {
    return {
      type: 'folder-workspace',
      key: `folder-workspace:folder-1${sectionKey ? `@${sectionKey}` : ''}`,
      folderWorkspace,
      projectGroup,
      depth: 0,
      groupDepth: 0,
      ...(sectionKey ? { sectionKey } : {})
    }
  }

  it.each(['single-location', 'duplicate-in-groups'] as const)(
    'numbers a workspace once, at its own row below the saved-view section (%s)',
    (policy) => {
      const first = worktree('first')
      const urgent = worktree('urgent')
      const rows = [
        item(urgent, section),
        folder(section),
        item(first, 'repo:repo-1'),
        item(urgent, 'repo:repo-1'),
        folder()
      ]

      expect(getRenderedWorktreesInSidebarOrder(rows, policy).map(({ id }) => id)).toEqual([
        'first',
        'urgent',
        'folder:folder-1'
      ])
    }
  )

  it('falls back to the section copy while the own row is collapsed away', () => {
    const urgent = worktree('urgent')
    const rows = [item(urgent, section), folder(section), item(worktree('first'), 'repo:repo-1')]

    expect(getRenderedWorktreesInSidebarOrder(rows, 'single-location').map(({ id }) => id)).toEqual(
      ['urgent', 'folder:folder-1', 'first']
    )
  })

  it('prefers a pinned row over a section copy when pinned rows have one place', () => {
    const urgent = worktree('urgent', true)
    const rows = [item(urgent, section), item(urgent, 'pinned')]

    expect(
      getPreferredWorktreeRows(
        rows.filter((row) => row.type === 'item'),
        'single-location'
      ).map((row) => row.sectionKey)
    ).toEqual(['pinned'])
  })
})
