import { expect, it } from 'vitest'
import type { FolderWorkspace } from '../../shared/folder-workspace-types'
import type { ProjectGroup } from '../../shared/project-group-types'
import type { Repo } from '../../shared/repo-types'
import { snapshotWorkspaceResolver } from './plugin-snapshot-workspace'

function repo(id: string, overrides: Partial<Repo> = {}): Repo {
  return { id, path: `/code/${id}`, displayName: id, badgeColor: 'gray', addedAt: 1, ...overrides }
}

function group(id: string, overrides: Partial<ProjectGroup> = {}): ProjectGroup {
  return {
    id,
    name: id,
    parentPath: null,
    parentGroupId: null,
    createdFrom: 'manual',
    tabOrder: 0,
    isCollapsed: false,
    color: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

function folder(id: string, projectGroupId: string): FolderWorkspace {
  return {
    id,
    projectGroupId,
    name: id,
    folderPath: `/notes/${id}`,
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    createdAt: 1,
    updatedAt: 1
  }
}

const resolve = snapshotWorkspaceResolver(
  {
    getRepos: () => [
      repo('git'),
      repo('plain', { kind: 'folder' }),
      repo('distant', { executionHostId: 'ssh:box' }),
      repo('member', { connectionId: 'box', projectGroupId: 'members' }),
      repo('twin'),
      repo('twin', { connectionId: 'box' })
    ],
    getProjectGroups: () => [
      group('own'),
      group('linked', { connectionId: 'box' }),
      group('members')
    ],
    getFolderWorkspaces: () => [
      folder('local', 'own'),
      folder('by-group', 'linked'),
      folder('by-member', 'members')
    ]
  },
  {
    showManagedWorktree: async (selector) => {
      const repoId = /^id:(\w+)::/.exec(selector)?.[1]
      if (!repoId) {
        throw new Error('selector_not_found')
      }
      return { path: `/code/${repoId}`, repoId }
    }
  }
)

it.each([
  ['worktree:git::/code/git', { kind: 'git', path: '/code/git', remote: false }],
  ['worktree:plain::/code/plain', { kind: 'folder', path: '/code/plain', remote: false }],
  ['worktree:distant::/code/distant', { kind: 'git', path: '/code/distant', remote: true }],
  ['folder:local', { kind: 'folder', path: '/notes/local', remote: false }],
  // Older rows name no connection of their own, and this computer may hold the same path.
  ['folder:by-group', { kind: 'folder', path: '/notes/by-group', remote: true }],
  ['folder:by-member', { kind: 'folder', path: '/notes/by-member', remote: true }],
  ['worktree:twin::/code/twin', null],
  ['worktree:gone', null],
  ['folder:gone', null]
])('places %s on the host that holds its files', async (workspaceId, expected) => {
  expect(await resolve(workspaceId)).toEqual(expected)
})
