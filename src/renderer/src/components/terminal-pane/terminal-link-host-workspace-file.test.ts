import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/runtime-environment-revision'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/runtime-compatibility-test-fixture'
import {
  TERMINAL_PATH_IN_PLACE_MAX_BYTES,
  TERMINAL_PATH_SCOPED_IN_PLACE_RUNTIME_CAPABILITY
} from '../../../../shared/runtime-file-contracts'
import { openDetectedFilePath } from './terminal-link-handlers'
import * as filePreview from '@/lib/file-preview'
import { activateAndRevealWorkspace } from '@/lib/worktree-activation'
import { downloadAndOpenRemoteTerminalFile } from './terminal-remote-file-download-open'
import { createTerminalLinkTestDoubles } from './terminal-link-handlers-test-fixtures'
import {
  flushDoubleRaf,
  installTerminalLinkTestEnvironment
} from './terminal-link-handlers-test-harness'

const doubles = createTerminalLinkTestDoubles()
const {
  storeState,
  statMock,
  openFileMock,
  openFilePathMock,
  runtimeEnvironmentCallMock,
  runtimeEnvironmentTransportCallMock
} = doubles

vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => storeState
  }
}))

vi.mock('@/lib/worktree-activation', () => ({
  activateAndRevealWorkspace: vi.fn(),
  activateAndRevealWorktree: vi.fn()
}))

vi.mock('@/lib/connection-context', () => ({
  getConnectionId: vi.fn(() => null)
}))

vi.mock('./terminal-remote-file-download-open', () => ({
  downloadAndOpenRemoteTerminalFile: vi.fn()
}))

installTerminalLinkTestEnvironment(doubles)

const featureWorktree = {
  worktreeId: 'wt-feat',
  worktreePath: '/repo/.quirky/worktrees/feat-x',
  runtimeEnvironmentId: 'env-1'
}

function hostAnswers(result: unknown): void {
  runtimeEnvironmentCallMock.mockResolvedValueOnce({
    id: 'rpc-1',
    ok: true,
    result,
    _meta: { runtimeId: 'remote-runtime' }
  })
}

describe('a paired-server link outside its own workspace', () => {
  beforeEach(() => replaceRuntimeEnvironmentRevisions([{ id: 'env-1', createdAt: 1 }]))
  afterEach(() => replaceRuntimeEnvironmentRevisions([]))

  it('does not switch workspaces when a legacy host omits the file owner', async () => {
    hostAnswers({
      worktree: 'wt-main',
      relativePath: 'src/index.ts',
      absolutePath: '/repo/src/index.ts',
      exists: true,
      isDirectory: false
    })

    openDetectedFilePath('/repo/src/index.ts', 3, null, featureWorktree)
    await flushDoubleRaf()

    expect(runtimeEnvironmentCallMock).toHaveBeenCalledWith(
      expect.objectContaining({
        selector: 'env-1',
        method: 'files.resolveTerminalPath',
        params: { worktree: 'id:wt-feat', pathText: '/repo/src/index.ts', crossWorkspace: true }
      })
    )
    expect(statMock).not.toHaveBeenCalled()
    expect(activateAndRevealWorkspace).not.toHaveBeenCalled()
    expect(openFileMock).not.toHaveBeenCalled()
  })

  it.each([
    { byteLength: 0, binary: false, inPlace: true },
    { byteLength: TERMINAL_PATH_IN_PLACE_MAX_BYTES, binary: false, inPlace: true },
    { byteLength: 128, binary: true, inPlace: false },
    { byteLength: 128, binary: undefined, inPlace: false },
    { byteLength: undefined, binary: false, inPlace: false },
    { byteLength: TERMINAL_PATH_IN_PLACE_MAX_BYTES + 1, binary: false, inPlace: false }
  ])(
    'routes a sibling terminal file by readable grant metadata: %j',
    async ({ byteLength, binary, inPlace }) => {
      const path = '/repo/src/index.ts'
      hostAnswers({
        worktree: 'wt-main',
        relativePath: 'src/index.ts',
        absolutePath: path,
        exists: true,
        isDirectory: false,
        openTarget: {
          kind: 'worktree-file',
          provider: 'local',
          relativePath: 'src/index.ts',
          absolutePath: path
        }
      })
      hostAnswers({
        worktree: 'wt-feat',
        relativePath: null,
        absolutePath: path,
        exists: true,
        isDirectory: false,
        openTarget: {
          kind: 'absolute-file',
          provider: 'local',
          absolutePath: path,
          grantId: 'grant-1',
          byteLength,
          binary
        }
      })

      openDetectedFilePath(path, 3, null, featureWorktree)
      await flushDoubleRaf()

      expect(runtimeEnvironmentTransportCallMock).toHaveBeenCalledWith(
        expect.objectContaining({
          expectedEnvironmentPairingRevision: 1,
          expectedEnvironmentRuntimeId: 'remote-runtime',
          params: { worktree: 'id:wt-feat', pathText: path, inPlaceOwner: 'wt-main' }
        })
      )
      expect(statMock).not.toHaveBeenCalled()
      if (!inPlace) {
        expect(activateAndRevealWorkspace).not.toHaveBeenCalled()
        expect(openFileMock).not.toHaveBeenCalled()
        return
      }
      expect(activateAndRevealWorkspace).toHaveBeenCalledExactlyOnceWith('wt-feat', {
        providesInitialSurface: true,
        executionHostId: 'runtime:env-1'
      })
      expect(openFileMock).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          worktreeId: 'wt-feat',
          relativePath: path,
          runtimeEnvironmentId: 'env-1',
          terminalArtifactGrantId: 'grant-1'
        }),
        { forceContentReload: true }
      )
    }
  )

  it('retains the host-resolved HTML owner when opening in another workspace', async () => {
    storeState.unifiedTabsByWorktree = {
      'wt-feat': [
        {
          id: 'source',
          entityId: 'term-1',
          groupId: 'source-group',
          contentType: 'terminal',
          executionHostId: 'runtime:env-1'
        }
      ]
    }
    hostAnswers({
      worktree: 'wt-main',
      relativePath: 'report.html',
      absolutePath: '/repo/report.html',
      exists: true,
      isDirectory: false
    })
    const plan = { status: 'doc-preview' } as const
    const previewPlan = vi
      .spyOn(filePreview, 'getWorkspaceFilePreviewPlan')
      .mockReturnValueOnce(plan)
    const openPreview = vi.spyOn(filePreview, 'openFileInBrowserTab').mockReturnValueOnce(plan)
    try {
      openDetectedFilePath('/repo/report.html', null, null, {
        ...featureWorktree,
        sourceTabId: 'source'
      })
      await flushDoubleRaf()

      expect(openPreview).toHaveBeenCalledWith(
        expect.objectContaining({
          filePath: '/repo/report.html',
          worktreeId: 'wt-main',
          fileExecutionHostId: 'runtime:env-1',
          linkContext: expect.objectContaining({
            linkIntent: expect.objectContaining({ workspaceId: 'wt-feat', hostId: 'runtime:env-1' })
          })
        })
      )
    } finally {
      previewPlan.mockRestore()
      openPreview.mockRestore()
    }
  })

  it.each(['old capability', 'changed pairing', 'unknown incarnation', 'invalid owner'])(
    'does not open or ask for an unscoped grant with %s',
    async (reason) => {
      const path = '/repo/src/index.ts'
      const status = createCompatibleRuntimeStatusResponse(
        reason === 'unknown incarnation' ? '' : 'remote-runtime'
      )
      if (reason === 'old capability') {
        status.result.capabilities = status.result.capabilities?.filter(
          (capability) => capability !== TERMINAL_PATH_SCOPED_IN_PLACE_RUNTIME_CAPABILITY
        )
      }
      runtimeEnvironmentTransportCallMock.mockImplementation((args: { method: string }) =>
        args.method === 'status.get' ? status : runtimeEnvironmentCallMock(args)
      )
      runtimeEnvironmentCallMock.mockImplementationOnce(async () => {
        if (reason === 'changed pairing') {
          replaceRuntimeEnvironmentRevisions([{ id: 'env-1', createdAt: 2 }])
        }
        return {
          ok: true,
          result: {
            worktree: 'wt-main',
            relativePath: 'src/index.ts',
            absolutePath: path,
            exists: true,
            isDirectory: false,
            openTarget: {
              kind: 'worktree-file',
              provider: reason === 'invalid owner' ? 'ssh' : 'local',
              relativePath: 'src/index.ts',
              absolutePath: path
            }
          },
          _meta: { runtimeId: 'remote-runtime' }
        }
      })

      openDetectedFilePath(path, null, null, featureWorktree)
      await flushDoubleRaf()

      expect(runtimeEnvironmentCallMock).toHaveBeenCalledTimes(1)
      expect(statMock).not.toHaveBeenCalled()
      expect(activateAndRevealWorkspace).not.toHaveBeenCalled()
      expect(openFileMock).not.toHaveBeenCalled()
    }
  )

  it('downloads a Shift-clicked host file instead of opening the same path on this computer', async () => {
    hostAnswers({
      worktree: 'wt-main',
      relativePath: 'src/index.ts',
      absolutePath: '/repo/src/index.ts',
      exists: true,
      isDirectory: false
    })

    openDetectedFilePath('/repo/src/index.ts', null, null, {
      ...featureWorktree,
      openWithSystemDefault: true
    })
    await flushDoubleRaf()

    expect(openFilePathMock).not.toHaveBeenCalled()
    expect(downloadAndOpenRemoteTerminalFile).toHaveBeenCalledWith(
      expect.objectContaining({ worktreeId: 'wt-main', worktreePath: '/repo' }),
      '/repo/src/index.ts'
    )
  })

  it('never opens a host directory on this computer', async () => {
    hostAnswers({
      worktree: 'wt-main',
      relativePath: 'docs',
      absolutePath: '/repo/docs',
      exists: true,
      isDirectory: true
    })

    openDetectedFilePath('/repo/docs', null, null, featureWorktree)
    await flushDoubleRaf()

    expect(openFilePathMock).not.toHaveBeenCalled()
    expect(openFileMock).not.toHaveBeenCalled()
  })

  it('reports a path missing from the host and this computer as not found', async () => {
    statMock.mockRejectedValueOnce(new Error('ENOENT: no such file'))
    hostAnswers({
      worktree: 'wt-feat',
      relativePath: null,
      absolutePath: '/etc/hosts',
      exists: false,
      isDirectory: false
    })
    const onOpenFailure = vi.fn()

    openDetectedFilePath('/etc/hosts', null, null, { ...featureWorktree, onOpenFailure })
    await flushDoubleRaf()

    expect(openFileMock).not.toHaveBeenCalled()
    expect(onOpenFailure).toHaveBeenCalledWith({
      verdict: 'missing',
      error: new Error('File not found on its host: /etc/hosts')
    })
  })

  it('reports a sibling-workspace file the host verified absent as missing', async () => {
    hostAnswers({
      worktree: 'wt-y',
      relativePath: 'src/gone.ts',
      absolutePath: '/repo/.quirky/worktrees/feat-y/src/gone.ts',
      exists: false,
      isDirectory: false
    })
    const onOpenFailure = vi.fn()

    openDetectedFilePath('/repo/.quirky/worktrees/feat-y/src/gone.ts', null, null, {
      ...featureWorktree,
      onOpenFailure
    })
    await flushDoubleRaf()

    expect(openFileMock).not.toHaveBeenCalled()
    expect(onOpenFailure).toHaveBeenCalledWith(expect.objectContaining({ verdict: 'missing' }))
  })

  it('keeps a file inside its own workspace on the plain stat path', async () => {
    hostAnswers({ size: 1, isDirectory: false, mtime: 1 })

    openDetectedFilePath('/repo/.quirky/worktrees/feat-x/a.ts', null, null, featureWorktree)
    await flushDoubleRaf()

    expect(runtimeEnvironmentCallMock).toHaveBeenCalledWith(
      expect.objectContaining({ method: 'files.stat' })
    )
    expect(runtimeEnvironmentCallMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ method: 'files.resolveTerminalPath' })
    )
    expect(openFileMock).toHaveBeenCalledWith(
      expect.objectContaining({ relativePath: 'a.ts', worktreeId: 'wt-feat' }),
      { forceContentReload: true }
    )
  })
})
