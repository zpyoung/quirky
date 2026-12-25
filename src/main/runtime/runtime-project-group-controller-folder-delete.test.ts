import { describe, expect, it, vi } from 'vitest'
import { RuntimeProjectGroupController } from './runtime-project-group-controller'
import type { FolderWorkspace } from '../../shared/folder-workspace-types'
import type { Repo } from '../../shared/repo-types'
import { getDefaultPersistedState } from '../../shared/constants'
import { createProjectGroup } from '../../shared/project-groups'
import { ProjectGroupPersistenceOperations } from '../persistence/tracking-repos/project-group-operations'
import type { LedgerCatalogRemoval } from './runtime-ledger-catalog-removal'

const workspace = {
  id: 'ws-1',
  projectGroupId: 'group-1',
  folderPath: '/tmp/ws'
} as FolderWorkspace

function createController(
  resolveFolderConnectionId: (workspace: FolderWorkspace) => string | null
) {
  const removeFolderWorkspace = vi.fn(() => true)
  const teardownFolderWorkspacePtys = vi.fn(async () => undefined)
  const cleanupRemovedFolderWorkspaceState = vi.fn()
  const notifyReposChanged = vi.fn()
  const controller = new RuntimeProjectGroupController({
    getStore: () => ({ getFolderWorkspaces: () => [workspace], removeFolderWorkspace }) as never,
    resolveRepo: async () => {
      throw new Error('unused')
    },
    notifyReposChanged,
    resolveFolderConnectionId,
    teardownFolderWorkspacePtys,
    cleanupRemovedFolderWorkspaceState,
    sleepFolderWorkspace: async () => undefined
  })
  return {
    controller,
    removeFolderWorkspace,
    teardownFolderWorkspacePtys,
    cleanupRemovedFolderWorkspaceState,
    notifyReposChanged
  }
}

describe('RuntimeProjectGroupController.deleteFolderWorkspace', () => {
  it('tears down PTYs and runtime state before removing the catalog row', async () => {
    const deps = createController(() => 'ssh-1')

    await expect(deps.controller.deleteFolderWorkspace('ws-1')).resolves.toEqual({ deleted: true })

    expect(deps.teardownFolderWorkspacePtys).toHaveBeenCalledWith('folder:ws-1', 'ssh-1')
    expect(deps.cleanupRemovedFolderWorkspaceState).toHaveBeenCalledWith('folder:ws-1')
    expect(deps.teardownFolderWorkspacePtys.mock.invocationCallOrder[0]).toBeLessThan(
      deps.removeFolderWorkspace.mock.invocationCallOrder[0]!
    )
    expect(deps.notifyReposChanged).toHaveBeenCalledTimes(1)
  })

  it('still deletes when the folder host is ambiguous, skipping only the PTY sweep', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const deps = createController(() => {
      throw new Error('folder_workspace_connection_ambiguous')
    })

    await expect(deps.controller.deleteFolderWorkspace('ws-1')).resolves.toEqual({ deleted: true })

    expect(deps.teardownFolderWorkspacePtys).not.toHaveBeenCalled()
    expect(deps.cleanupRemovedFolderWorkspaceState).toHaveBeenCalledWith('folder:ws-1')
    expect(deps.removeFolderWorkspace).toHaveBeenCalledWith('ws-1')
    warn.mockRestore()
  })
})

function folder(id: string, projectGroupId: string): FolderWorkspace {
  return {
    id,
    projectGroupId,
    name: id,
    folderPath: `/tmp/${id}`,
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    createdAt: 0,
    updatedAt: 0
  }
}

function createGroupController(withCatalogRemoval?: LedgerCatalogRemoval) {
  const group = (id: string, parentGroupId: string | null, connectionId: string | null) => ({
    ...createProjectGroup({
      name: id,
      createdFrom: 'manual',
      tabOrder: 0,
      parentGroupId,
      connectionId
    }),
    id
  })
  const nestedRepo: Repo = {
    id: 'repo-nested',
    path: '/tmp/repo-nested',
    displayName: 'Nested',
    badgeColor: '#111',
    addedAt: 0,
    projectGroupId: 'child'
  }
  const state = getDefaultPersistedState('/home/test')
  state.projectGroups = [
    group('root', null, null),
    group('child', 'root', 'ssh-1'),
    group('sibling', null, null)
  ]
  state.folderWorkspaces = [folder('ws-nested', 'child'), folder('ws-sibling', 'sibling')]
  state.repos = [nestedRepo]
  const operations = new ProjectGroupPersistenceOperations({
    state,
    scheduleSave: () => undefined,
    removeWorkspaceLineageForFolderParent: () => undefined,
    pruneMobileClientTabSelections: () => undefined
  })
  const store = {
    getRepos: () => state.repos,
    getProjectGroups: () => operations.getProjectGroups(),
    getFolderWorkspaces: () => state.folderWorkspaces ?? [],
    deleteProjectGroup: (groupId: string) => operations.deleteProjectGroup(groupId),
    removeProjectForHost: (target: { id: string }) => {
      state.repos = state.repos.filter((repo) => repo.id !== target.id)
    }
  }
  const teardownFolderWorkspacePtys = vi.fn(async () => undefined)
  const cleanupRemovedFolderWorkspaceState = vi.fn()
  const stopProjectTerminals = vi.fn(async () => undefined)
  const controller = new RuntimeProjectGroupController({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial store with only the members group deletion reads.
    getStore: () => store as never,
    resolveRepo: async () => {
      throw new Error('unused')
    },
    notifyReposChanged: vi.fn(),
    withCatalogRemoval,
    // Reads the group row, as the runtime does, so it only answers while that row exists.
    resolveFolderConnectionId: (row) => {
      const owner = store.getProjectGroups().find((entry) => entry.id === row.projectGroupId)
      if (!owner) {
        throw new Error('group row already removed')
      }
      return owner.connectionId ?? null
    },
    teardownFolderWorkspacePtys,
    cleanupRemovedFolderWorkspaceState,
    sleepFolderWorkspace: async () => undefined,
    stopProjectTerminals
  })
  return {
    controller,
    state,
    nestedRepo,
    teardownFolderWorkspacePtys,
    cleanupRemovedFolderWorkspaceState,
    stopProjectTerminals
  }
}

describe('RuntimeProjectGroupController.deleteGroup', () => {
  it('tears down the folder workspaces of nested groups on their own host', async () => {
    const deps = createGroupController()

    await expect(deps.controller.deleteGroup('root')).resolves.toEqual({ deleted: true })

    expect(deps.state.folderWorkspaces?.map((row) => row.id)).toEqual(['ws-sibling'])
    expect(deps.teardownFolderWorkspacePtys.mock.calls).toEqual([['folder:ws-nested', 'ssh-1']])
    expect(deps.cleanupRemovedFolderWorkspaceState.mock.calls).toEqual([['folder:ws-nested']])
    expect(deps.stopProjectTerminals).not.toHaveBeenCalled()
  })

  it('stops the sessions of the contained projects it removes', async () => {
    const deps = createGroupController()

    await deps.controller.deleteGroup('root', { removeContainedProjects: true })

    expect(deps.state.repos).toEqual([])
    expect(deps.stopProjectTerminals).toHaveBeenCalledExactlyOnceWith(
      deps.nestedRepo,
      expect.objectContaining({ closeStructuredSessions: true })
    )
  })

  it('stops nothing when a ledger conflict refuses the delete', async () => {
    const deps = createGroupController(async () => {
      throw new Error('ledger_removal_conflict')
    })

    await expect(
      deps.controller.deleteGroup('root', { removeContainedProjects: true })
    ).rejects.toThrow('ledger_removal_conflict')

    expect(deps.state.folderWorkspaces).toHaveLength(2)
    expect(deps.teardownFolderWorkspacePtys).not.toHaveBeenCalled()
    expect(deps.cleanupRemovedFolderWorkspaceState).not.toHaveBeenCalled()
    expect(deps.stopProjectTerminals).not.toHaveBeenCalled()
  })
})
