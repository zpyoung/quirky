import './rpc/unused-default-rpc-methods.test-fixture'
import { createHash, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FolderWorkspace } from '../../shared/folder-workspace-types'
import type { ProjectGroup } from '../../shared/project-group-types'
import { RpcDispatcher } from './rpc/dispatcher'
import { FOLDER_WORKSPACE_METHODS } from './rpc/methods/folder-workspace'
import type { QuirkyRuntimeService } from './quirky-runtime'
import type { RuntimeStore } from './runtime-store-contract'
import { RuntimeProjectGroupController } from './runtime-project-group-controller'

const execute = vi.hoisted(() =>
  vi.fn(async (_kind: string, _path: string) => ({ success: true, output: '' }))
)
vi.mock('../hooks', async (load) => ({
  ...(await load<typeof import('../hooks')>()),
  runResolvedHook: execute
}))

const command = 'inert-test-command'
const approvedHash = createHash('sha256').update(command).digest('hex')
const runtimeId = 'archive-owner'

function fixture(folderPath = tmpdir()) {
  let row: FolderWorkspace | undefined = {
    id: 'folder-1',
    projectGroupId: 'group-1',
    folderPath,
    name: 'Scratch folder',
    createdAt: 2,
    updatedAt: 2,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    linkedTask: null,
    comment: ''
  }
  const group: ProjectGroup = {
    id: 'group-1',
    name: 'Scratch group',
    parentPath: null,
    parentGroupId: null,
    createdFrom: 'manual',
    tabOrder: 0,
    isCollapsed: false,
    color: null,
    createdAt: 1,
    updatedAt: 1,
    folderScripts: { setup: '', archive: command }
  }
  const store = {
    getFolderWorkspaces: () => (row ? [row] : []),
    getProjectGroups: () => [group],
    removeFolderWorkspace: () => {
      const deleted = Boolean(row)
      row = undefined
      return deleted
    }
  }
  const controller = new RuntimeProjectGroupController({
    // SAFETY: this controller path only uses the folder/group methods on the scratch catalog.
    getStore: () => store as unknown as RuntimeStore,
    resolveRepo: async () => {
      throw new Error('Unexpected repo lookup')
    },
    notifyReposChanged: () => {},
    resolveFolderConnectionId: (workspace) => workspace.connectionId ?? null,
    teardownFolderWorkspacePtys: async () => {},
    cleanupRemovedFolderWorkspaceState: () => {},
    sleepFolderWorkspace: async () => {}
  })
  const runtime = {
    getRuntimeId: () => runtimeId,
    deleteFolderWorkspace: controller.deleteFolderWorkspace.bind(controller)
  }
  const rpc = new RpcDispatcher({
    // SAFETY: only the folder delete and reviewed remove handlers are invoked.
    runtime: runtime as unknown as QuirkyRuntimeService,
    methods: FOLDER_WORKSPACE_METHODS
  })
  const proof = { folderPath, registeredAt: 2, projectGroupId: group.id }
  const request = (patch = {}) =>
    rpc.dispatch({
      id: 'archive',
      authToken: 'fixture',
      method: 'folderWorkspace.removeReviewed',
      params: {
        runtimeId,
        workspace: { kind: 'group-folder', id: 'folder-1' },
        approvedHash,
        target: proof,
        ...patch
      }
    })
  return {
    rpc,
    request,
    group,
    current: () => row,
    replace: (patch: Partial<FolderWorkspace>) => {
      if (row) row = { ...row, ...patch }
    }
  }
}

beforeEach(() => {
  execute.mockReset().mockResolvedValue({ success: true, output: '' })
})

describe('reviewed folder archive receipt', () => {
  it('does not execute on a bare legacy runHooks request', async () => {
    const f = fixture()
    const reply = await f.rpc.dispatch({
      id: 'old',
      authToken: 'fixture',
      method: 'folderWorkspace.delete',
      params: { folderWorkspaceId: 'folder-1', runHooks: true }
    })
    expect(reply).toMatchObject({
      ok: true,
      result: { deleted: true, archiveHookSkipped: { reason: 'skipped' } }
    })
    expect(f.current()).toBeUndefined()
    expect(execute).not.toHaveBeenCalled()
  })

  it.each([
    { folderPath: (path: string) => join(path, 'changed') },
    { createdAt: () => 3 },
    { connectionId: () => 'changed-owner' }
  ])('refuses a changed registration without consuming it (%j)', async (change) => {
    const f = fixture()
    const patch =
      'folderPath' in change && change.folderPath
        ? { folderPath: change.folderPath(tmpdir()) }
        : 'createdAt' in change && change.createdAt
          ? { createdAt: change.createdAt() }
          : { connectionId: 'changed-owner' }
    f.replace(patch)
    await expect(f.request()).resolves.toMatchObject({ ok: false })
    expect(f.current()).toMatchObject(patch)
    expect(execute).not.toHaveBeenCalled()
  })

  it('refuses missing proof, another runtime and changed command', async () => {
    const f = fixture()
    await expect(f.request({ approvedHash: undefined })).resolves.toMatchObject({ ok: false })
    await expect(f.request({ runtimeId: 'replacement' })).resolves.toMatchObject({ ok: false })
    f.group.folderScripts = { setup: '', archive: 'changed' }
    await expect(f.request()).resolves.toMatchObject({ ok: false })
    expect(f.current()).toBeDefined()
    expect(execute).not.toHaveBeenCalled()
  })

  it('reports not executed when the reviewed folder is missing', async () => {
    const f = fixture(join(tmpdir(), randomUUID()))
    await expect(f.request()).resolves.toMatchObject({
      ok: true,
      result: { removed: true, folderArchiveExecution: 'not-executed' }
    })
    expect(f.current()).toBeUndefined()
    expect(execute).not.toHaveBeenCalled()
  })

  it('reports completion only after the inert executor completes and never replays a duplicate', async () => {
    const f = fixture()
    const entered = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<{ success: boolean; output: string }>()
    execute.mockImplementationOnce(async () => {
      entered.resolve()
      return finish.promise
    })
    const first = f.request()
    await entered.promise
    expect(f.current()).toBeDefined()
    await expect(f.request()).resolves.toMatchObject({ ok: false })
    finish.resolve({ success: true, output: '' })
    await expect(first).resolves.toMatchObject({
      ok: true,
      result: { removed: true, folderArchiveExecution: 'completed', archiveHookRan: true }
    })
    await expect(f.request()).resolves.toMatchObject({ ok: false })
    expect(f.current()).toBeUndefined()
    expect(execute).toHaveBeenCalledTimes(1)
  })
})
