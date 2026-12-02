import { describe, expect, it, vi } from 'vitest'
import { RuntimeProjectGroupController } from './runtime-project-group-controller'
import type { FolderWorkspace } from '../../shared/folder-workspace-types'

function createController(row: FolderWorkspace) {
  const store = {
    getFolderWorkspaces: () => [row],
    updateFolderWorkspace: (_id: string, updates: Partial<FolderWorkspace>) =>
      Object.assign(row, updates)
  }
  const sleepFolderWorkspace = vi.fn(async () => undefined)
  const controller = new RuntimeProjectGroupController({
    // mutates the shared row, like the real store
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial store with only the members the update path reads.
    getStore: () => store as never,
    resolveRepo: async () => {
      throw new Error('unused')
    },
    notifyReposChanged: vi.fn(),
    resolveFolderConnectionId: () => null,
    teardownFolderWorkspacePtys: async () => undefined,
    cleanupRemovedFolderWorkspaceState: vi.fn(),
    sleepFolderWorkspace
  })
  return { controller, sleepFolderWorkspace }
}

function row(isArchived: boolean): FolderWorkspace {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields the archive path reads.
  return {
    id: 'ws-1',
    projectGroupId: 'group-1',
    folderPath: '/tmp/ws',
    isArchived
  } as FolderWorkspace
}

describe('RuntimeProjectGroupController.updateFolderWorkspace archive', () => {
  it('sleeps the workspace when archiving an active one', async () => {
    const { controller, sleepFolderWorkspace } = createController(row(false))
    await controller.updateFolderWorkspace('ws-1', { isArchived: true })
    expect(sleepFolderWorkspace).toHaveBeenCalledWith('folder:ws-1')
  })

  it('does not sleep again when the workspace was already archived', async () => {
    const { controller, sleepFolderWorkspace } = createController(row(true))
    await controller.updateFolderWorkspace('ws-1', { isArchived: true })
    expect(sleepFolderWorkspace).not.toHaveBeenCalled()
  })
})
