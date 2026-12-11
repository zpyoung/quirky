import './rpc/unused-default-rpc-methods.test-fixture'
import { createHash, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FolderWorkspace } from '../../shared/folder-workspace-types'
import type { ProjectGroup } from '../../shared/project-group-types'
import { RpcDispatcher } from './rpc/dispatcher'
import type { RpcDispatchStreamingOptions } from './rpc/dispatcher-stream-options'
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
const pairedRuntime: RpcDispatchStreamingOptions = {
  callerScope: { kind: 'runtime-paired', grants: [] },
  clientKind: 'runtime'
}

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
    getRepos: () => [],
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
    getFolderWorkspacePathStatus: controller.getFolderPathStatus.bind(controller),
    deleteFolderWorkspace: controller.deleteFolderWorkspace.bind(controller)
  }
  const rpc = new RpcDispatcher({
    // SAFETY: only the folder delete and reviewed remove handlers are invoked.
    runtime: runtime as unknown as QuirkyRuntimeService,
    methods: FOLDER_WORKSPACE_METHODS
  })
  const proof = { folderPath, registeredAt: 2, projectGroupId: group.id }
  const request = (patch = {}, options?: RpcDispatchStreamingOptions) =>
    rpc.dispatch(
      {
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
      },
      options
    )
  return {
    rpc,
    request,
    preview: (options: RpcDispatchStreamingOptions, includeArchiveReview?: boolean) =>
      rpc.dispatch(
        {
          id: 'preview',
          authToken: 'fixture',
          method: 'folderWorkspace.getPathStatus',
          params: { scope: 'folder-workspace', folderWorkspaceId: 'folder-1', includeArchiveReview }
        },
        options
      ),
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
  it('exposes the selected archive only to an existing runtime device on explicit preview', async () => {
    const path = tmpdir()
    const f = fixture(path)
    const script = 'fixture: first line\n  fixture: second line'
    f.group.folderScripts = { setup: 'fixture: unrelated setup', archive: `\n${script}\n` }
    const preview = await f.preview(pairedRuntime, true)
    expect(preview).toMatchObject({
      ok: true,
      _meta: { runtimeId },
      result: {
        status: {
          path,
          archiveReview: {
            script,
            hash: createHash('sha256').update(script).digest('hex'),
            folderArchiveReviewVersion: 1,
            target: { folderPath: path, projectGroupId: f.group.id, registeredAt: 2 }
          }
        }
      }
    })
    expect(await f.preview(pairedRuntime)).toMatchObject({
      ok: true,
      result: { status: { path, exists: true } }
    })
    expect(JSON.stringify(await f.preview(pairedRuntime))).not.toContain(script)
    expect(execute).not.toHaveBeenCalled()
    expect(f.current()).toBeDefined()
  })

  it.each([false, true])(
    'keeps mobile devices outside review authority (delegated=%s)',
    async (delegated) => {
      const f = fixture()
      const mobile: RpcDispatchStreamingOptions = {
        callerScope: { kind: 'mobile', delegated },
        clientKind: 'mobile'
      }
      await expect(f.preview(mobile, true)).resolves.toMatchObject({
        ok: false,
        error: { code: 'forbidden' }
      })
      await expect(f.request({}, mobile)).resolves.toMatchObject({
        ok: false,
        error: { code: 'forbidden' }
      })
      expect(execute).not.toHaveBeenCalled()
      expect(f.current()).toBeDefined()
    }
  )

  it('omits the preview for an oversized script or a foreign folder owner', async () => {
    const f = fixture()
    f.group.folderScripts = { setup: '', archive: 'é'.repeat(32_769) }
    expect(JSON.stringify(await f.preview(pairedRuntime, true))).not.toContain('archiveReview')
    f.group.folderScripts = { setup: '', archive: command }
    f.replace({ connectionId: 'other-owner' })
    expect(JSON.stringify(await f.preview(pairedRuntime, true))).not.toContain(command)
    expect(execute).not.toHaveBeenCalled()
  })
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
    const first = f.request({}, pairedRuntime)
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
