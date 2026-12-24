import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceAttachment } from '../../shared/worktree/types'
import {
  FolderWorkspaceCreate,
  FolderWorkspaceUpdate
} from '../../shared/rpc-contract/folder-workspace-params'
import { closeTestStores, createStore, testState } from '../persistence-test-harness'
import { RuntimeProjectGroupController } from './runtime-project-group-controller'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

const linkedItems: WorkspaceAttachment[] = [
  { provider: 'github', type: 'pr', number: 7 },
  { provider: 'gitlab', type: 'mr', number: 8 },
  { provider: 'linear', type: 'issue', number: 0, identifier: 'APP-42' }
]

function createFixture() {
  const store = createStore()
  const group = store.createProjectGroup({
    name: 'Docs',
    parentPath: testState.dir,
    createdFrom: 'folder-scan'
  })
  const sleepFolderWorkspace = vi.fn(async () => ({ worktreeId: 'w' }))
  const controller = new RuntimeProjectGroupController({
    getStore: () => store,
    resolveRepo: vi.fn(),
    notifyReposChanged: vi.fn(),
    resolveFolderConnectionId: () => null,
    teardownFolderWorkspacePtys: vi.fn(),
    cleanupRemovedFolderWorkspaceState: vi.fn(),
    sleepFolderWorkspace
  })
  return { store, group, controller, sleepFolderWorkspace }
}

describe('folder workspace attachments', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'quirky-folder-attachments-'))
  })
  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('preserves all attachments through update, durable reload, and list', async () => {
    const { store, group, controller } = createFixture()
    const workspace = store.createFolderWorkspace({ projectGroupId: group.id })
    await expect(
      controller.updateFolderWorkspace(workspace.id, { linkedItems })
    ).resolves.toMatchObject({ linkedItems })
    store.flush()
    const restored = createStore()
    expect(restored.getFolderWorkspace(workspace.id)?.linkedItems).toEqual(linkedItems)
    expect(controller.listVisibleFolderWorkspaces()).toContainEqual(
      expect.objectContaining({ linkedItems })
    )
    await expect(
      controller.updateFolderWorkspace(workspace.id, { linkedItems: [] })
    ).resolves.toMatchObject({ linkedItems: [], linkedTask: null })
  })

  it('preserves collections on creation and rejects malformed attachment writes', async () => {
    const { group, controller } = createFixture()
    await expect(
      controller.createFolderWorkspace({ projectGroupId: group.id, linkedItems })
    ).resolves.toMatchObject({ linkedItems })
    expect(
      FolderWorkspaceCreate.safeParse({ projectGroupId: group.id, linkedItems: [{}] }).success
    ).toBe(false)
  })

  it('preserves concurrent collection additions', async () => {
    const { store, group, controller } = createFixture()
    const base = [linkedItems[0]]
    const workspace = store.createFolderWorkspace({ projectGroupId: group.id, linkedItems: base })
    await controller.updateFolderWorkspace(workspace.id, {
      linkedItemsBase: base,
      linkedItems: [linkedItems[0], linkedItems[1]]
    })
    await controller.updateFolderWorkspace(workspace.id, {
      linkedItemsBase: base,
      linkedItems: [linkedItems[2]]
    })
    expect(store.getFolderWorkspace(workspace.id)?.linkedItems).toEqual([
      linkedItems[1],
      linkedItems[2]
    ])
  })

  it('sleeps on the archive transition and accepts a cleared unread source', async () => {
    const { store, group, controller, sleepFolderWorkspace } = createFixture()
    const workspace = store.createFolderWorkspace({ projectGroupId: group.id })
    expect(
      FolderWorkspaceUpdate.safeParse({
        folderWorkspaceId: workspace.id,
        updates: { isUnread: false, unreadSource: null }
      }).success
    ).toBe(true)
    await controller.updateFolderWorkspace(workspace.id, { isArchived: true })
    await controller.updateFolderWorkspace(workspace.id, { isArchived: true })
    expect(sleepFolderWorkspace).toHaveBeenCalledTimes(1)
  })
})
