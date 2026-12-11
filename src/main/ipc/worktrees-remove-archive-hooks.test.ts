import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  removeWorktreeLinkedPathsMock,
  findExistingWorktreeSymlinkPathsMock,
  assertWorktreeCleanForRemovalMock,
  removeWorktreeMock,
  getEffectiveHooksMock,
  runHookMock,
  loadHooksMock,
  killAllProcessesForWorktreeMock
} from './worktrees-test-module-mocks'
import { handlers, setupWorktreeHandlers, store } from './worktrees-test-harness'
import { mockKnownFeatureWorktree } from './worktrees-test-fixtures'
import {
  ARCHIVE_HOOK_FAILED_REMOVAL_CODE,
  asArchiveHookRefusal,
  type WorktreeArchiveHookFailedError
} from '../../shared/worktree/archive-hook-removal-gate'
import type { RemoveWorktreeResult } from '../../shared/worktree/create-types'
import type { RemoveWorktreeArgs } from './worktrees/ipc-context-schemas'
import type { WorktreeRuntimeStub } from './worktrees-test-runtime-stub'

vi.mock('electron', async () =>
  (await import('./worktrees-test-module-mocks')).electronModuleMock()
)
vi.mock('../git/worktree', async () =>
  (await import('./worktrees-test-module-mocks')).gitWorktreeModuleMock()
)
vi.mock('../git/runner', async () =>
  (await import('./worktrees-test-module-mocks')).gitRunnerModuleMock()
)
vi.mock('../git/repo', async () =>
  (await import('./worktrees-test-module-mocks')).gitRepoModuleMock()
)
vi.mock('../git/git-username', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveLocalGitUsername: (await import('./worktrees-test-module-mocks'))
    .resolveLocalGitUsernameMock
}))
vi.mock('../github/client', async () =>
  (await import('./worktrees-test-module-mocks')).githubClientModuleMock()
)
vi.mock('../source-control/hosted-review', async () =>
  (await import('./worktrees-test-module-mocks')).hostedReviewModuleMock()
)
vi.mock('../providers/ssh-filesystem-dispatch', async () =>
  (await import('./worktrees-test-module-mocks')).sshFilesystemDispatchModuleMock()
)
vi.mock('./worktree-symlinks', async () =>
  (await import('./worktrees-test-module-mocks')).worktreeSymlinksModuleMock()
)
const runResolvedHook = vi.hoisted(() => vi.fn())
vi.mock('../hooks', async () => ({
  ...(await import('./worktrees-test-module-mocks')).hooksModuleMock(),
  runResolvedHook
}))
vi.mock('../setup-runner-script-text', async (importOriginal) =>
  (await import('./worktrees-test-module-mocks')).setupRunnerScriptTextModuleMock(
    (await importOriginal()) as Record<string, unknown>
  )
)
vi.mock('../worktree-runner-script', async (importOriginal) =>
  (await import('./worktrees-test-module-mocks')).worktreeRunnerScriptModuleMock(
    (await importOriginal()) as Record<string, unknown>
  )
)
vi.mock('../effective-hook-config', async (importOriginal) =>
  (await import('./worktrees-test-module-mocks')).effectiveHookConfigModuleMock(
    (await importOriginal()) as Record<string, unknown>
  )
)
vi.mock('../setup-hook-env-vars', async (importOriginal) =>
  (await import('./worktrees-test-module-mocks')).setupHookEnvVarsModuleMock(
    (await importOriginal()) as Record<string, unknown>
  )
)
vi.mock('./worktree-logic', async (importOriginal) =>
  (await import('./worktrees-test-module-mocks')).worktreeLogicModuleMock(
    (await importOriginal()) as Record<string, unknown>
  )
)
vi.mock('../terminal-history-deletion', async () =>
  (await import('./worktrees-test-module-mocks')).terminalHistoryDeletionModuleMock()
)
vi.mock('../ports/advertised-url-watcher', async () =>
  (await import('./worktrees-test-module-mocks')).advertisedUrlWatcherModuleMock()
)
vi.mock('../workspace-cleanup-scan-snapshot', async () =>
  (await import('./worktrees-test-module-mocks')).workspaceCleanupScanSnapshotModuleMock()
)
vi.mock('../workspace-space-analysis-snapshot', async () =>
  (await import('./worktrees-test-module-mocks')).workspaceSpaceAnalysisSnapshotModuleMock()
)
vi.mock('../workspace-cleanup-removal-snapshot-prune', async () =>
  (await import('./worktrees-test-module-mocks')).workspaceCleanupRemovalSnapshotPruneModuleMock()
)
vi.mock('../runtime/worktree-teardown', async () =>
  (await import('./worktrees-test-module-mocks')).worktreeTeardownModuleMock()
)
vi.mock('./pty/provider/registry', async () =>
  (await import('./worktrees-test-module-mocks')).ptyRegistryModuleMock()
)
vi.mock('./pty/provider/state-cleanup', async () =>
  (await import('./worktrees-test-module-mocks')).ptyStateCleanupModuleMock()
)

// The shared IPC surface types every handler as returning `unknown`; removal's contract is
// narrower, and #19334's whole point is that a caller can name and branch on it.
async function removeWorktreeViaIpc(args: RemoveWorktreeArgs): Promise<RemoveWorktreeResult> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the registry types every handler as `(...) => unknown`, so this is the only place the real `worktrees:remove` return shape can be named; the production caller in worktree-ipc.ts declares the same type.
  return (await handlers['worktrees:remove'](null, args)) as RemoveWorktreeResult
}

/** Narrows through the exported error class — the same branch a real caller would write. */
async function expectArchiveHookRefusal(
  args: RemoveWorktreeArgs
): Promise<WorktreeArchiveHookFailedError> {
  try {
    await removeWorktreeViaIpc(args)
  } catch (error) {
    return asArchiveHookRefusal(error)
  }
  throw new Error(`expected removal of ${args.worktreeId} to be refused by the archive hook`)
}

// Why: every removal and listing reply now names the catalog it produced or scanned.
const anyCatalogVersion = { epoch: expect.any(String), sequence: expect.any(Number) }

describe('registerWorktreeHandlers', () => {
  let runtimeStub: WorktreeRuntimeStub

  beforeEach(() => {
    runtimeStub = setupWorktreeHandlers()
    runResolvedHook.mockReset()
  })

  it('runs the archive hook on remove when skipArchive is not set', async () => {
    mockKnownFeatureWorktree()
    removeWorktreeMock.mockResolvedValue(undefined)
    getEffectiveHooksMock.mockReturnValue({
      scripts: {
        archive: 'echo archived'
      }
    })
    runHookMock.mockResolvedValue({ success: true, output: '' })

    await handlers['worktrees:remove'](null, {
      worktreeId: 'repo-1::/workspace/feature-wt'
    })

    expect(runHookMock).toHaveBeenCalledWith(
      'archive',
      '/workspace/feature-wt',
      expect.objectContaining({ id: 'repo-1' }),
      undefined,
      {}
    )
    expect(removeWorktreeMock).toHaveBeenCalledWith(
      '/workspace/repo',
      '/workspace/feature-wt',
      false,
      expect.objectContaining({
        knownRemovedWorktree: expect.objectContaining({
          branch: 'feature',
          head: 'feature',
          path: '/workspace/feature-wt'
        })
      })
    )
  })

  it('passes project shared links through the IPC removal preflight and cleanup', async () => {
    mockKnownFeatureWorktree()
    loadHooksMock.mockReturnValue({
      worktree: { sharedDirectories: ['node_modules'] }
    })
    findExistingWorktreeSymlinkPathsMock.mockResolvedValue(['node_modules'])
    removeWorktreeMock.mockResolvedValue({})

    await handlers['worktrees:remove'](null, {
      worktreeId: 'repo-1::/workspace/feature-wt'
    })

    expect(findExistingWorktreeSymlinkPathsMock).toHaveBeenCalledWith('/workspace/feature-wt', [
      'node_modules'
    ])
    expect(assertWorktreeCleanForRemovalMock).toHaveBeenCalledWith('/workspace/feature-wt', false, {
      ignoredUntrackedPaths: ['node_modules']
    })
    expect(removeWorktreeLinkedPathsMock).toHaveBeenCalledWith('/workspace/feature-wt', [
      'node_modules'
    ])
    // Why order matters: linked-path deletion is destructive, so PTYs must release every handle
    // before Windows or WSL filesystem cleanup starts (mirrors the runtime removal path).
    expect(killAllProcessesForWorktreeMock).toHaveBeenCalled()
    // Latest PTY sweep vs earliest deletion: a later sweep would mean handles were still open.
    expect(Math.max(...killAllProcessesForWorktreeMock.mock.invocationCallOrder)).toBeLessThan(
      Math.min(...removeWorktreeLinkedPathsMock.mock.invocationCallOrder)
    )
  })

  it('does not remove a worktree when watcher teardown cannot release it', async () => {
    mockKnownFeatureWorktree()
    store.getRepo.mockReturnValue({
      id: 'repo-1',
      path: '/workspace/repo',
      displayName: 'repo',
      badgeColor: '#000',
      addedAt: 0,
      symlinkPaths: ['node_modules']
    })
    runtimeStub.closeFileWatchersForRemoval.mockRejectedValue(
      new Error('file watcher process did not exit after termination deadline')
    )

    await expect(
      handlers['worktrees:remove'](null, {
        worktreeId: 'repo-1::/workspace/feature-wt'
      })
    ).rejects.toThrow('file watcher process did not exit after termination deadline')

    expect(removeWorktreeMock).not.toHaveBeenCalled()
    expect(removeWorktreeLinkedPathsMock).not.toHaveBeenCalled()
    expect(store.removeWorktreeMeta).not.toHaveBeenCalled()
  })

  it('releases the watcher-install fence when worktree deletion fails', async () => {
    mockKnownFeatureWorktree()
    const finish = vi.fn().mockResolvedValue(undefined)
    runtimeStub.acquireFileWatcherRemoval.mockResolvedValueOnce({
      finish
    })
    removeWorktreeMock.mockRejectedValueOnce(new Error('delete failed'))

    await expect(
      handlers['worktrees:remove'](null, {
        worktreeId: 'repo-1::/workspace/feature-wt'
      })
    ).rejects.toThrow('delete failed')

    expect(finish).toHaveBeenCalledWith(false)
    expect(store.removeWorktreeMeta).not.toHaveBeenCalled()
  })

  it('skips the archive hook on remove when skipArchive is true', async () => {
    mockKnownFeatureWorktree()
    removeWorktreeMock.mockResolvedValue(undefined)
    getEffectiveHooksMock.mockReturnValue({
      scripts: {
        archive: 'echo archived'
      }
    })
    runHookMock.mockResolvedValue({ success: true, output: '' })

    await handlers['worktrees:remove'](null, {
      worktreeId: 'repo-1::/workspace/feature-wt',
      skipArchive: true
    })

    expect(runHookMock).not.toHaveBeenCalled()
    expect(removeWorktreeMock).toHaveBeenCalledWith(
      '/workspace/repo',
      '/workspace/feature-wt',
      false,
      expect.objectContaining({
        knownRemovedWorktree: expect.objectContaining({
          branch: 'feature',
          head: 'feature',
          path: '/workspace/feature-wt'
        })
      })
    )
  })

  // Regression cover for #19334: a failed archive hook is a blocking precondition, not an advisory.
  it('refuses removal and mutates nothing when the local archive hook exits 23', async () => {
    mockKnownFeatureWorktree()
    removeWorktreeMock.mockResolvedValue(undefined)
    getEffectiveHooksMock.mockReturnValue({
      scripts: { archive: 'echo archived' }
    })
    runHookMock.mockResolvedValue({
      success: false,
      output: 'backup target unreachable',
      exitCode: 23
    })

    const refusal = await expectArchiveHookRefusal({
      worktreeId: 'repo-1::/workspace/feature-wt'
    })

    expect(refusal.code).toBe(ARCHIVE_HOOK_FAILED_REMOVAL_CODE)
    expect(refusal.data).toEqual({
      worktreePath: '/workspace/feature-wt',
      outcome: 'exited',
      exitCode: 23,
      output: 'backup target unreachable'
    })
    expect(killAllProcessesForWorktreeMock).not.toHaveBeenCalled()
    expect(assertWorktreeCleanForRemovalMock).not.toHaveBeenCalled()
    expect(removeWorktreeMock).not.toHaveBeenCalled()
    expect(removeWorktreeLinkedPathsMock).not.toHaveBeenCalled()
    expect(store.removeWorktreeMeta).not.toHaveBeenCalled()
  })

  it('classifies a local archive hook that never reported an exit as unverifiable', async () => {
    mockKnownFeatureWorktree()
    getEffectiveHooksMock.mockReturnValue({
      scripts: { archive: 'echo archived' }
    })
    runHookMock.mockResolvedValue({
      success: false,
      output: 'Hook timed out after 120000ms.'
    })

    const refusal = await expectArchiveHookRefusal({
      worktreeId: 'repo-1::/workspace/feature-wt'
    })

    expect(refusal.data).toEqual({
      worktreePath: '/workspace/feature-wt',
      outcome: 'unverifiable',
      output: 'Hook timed out after 120000ms.'
    })
    expect(removeWorktreeMock).not.toHaveBeenCalled()
    expect(store.removeWorktreeMeta).not.toHaveBeenCalled()
  })

  it('removes and records the waiver when a failed archive hook is explicitly overridden', async () => {
    mockKnownFeatureWorktree()
    removeWorktreeMock.mockResolvedValue({})
    getEffectiveHooksMock.mockReturnValue({
      scripts: { archive: 'echo archived' }
    })
    runHookMock.mockResolvedValue({
      success: false,
      output: 'boom',
      exitCode: 23
    })

    const result = await removeWorktreeViaIpc({
      worktreeId: 'repo-1::/workspace/feature-wt',
      allowFailedArchiveHook: true
    })

    expect(result.archiveHookOverride).toEqual({
      worktreePath: '/workspace/feature-wt',
      outcome: 'exited',
      exitCode: 23,
      output: 'boom',
      overridden: true
    })
    expect(removeWorktreeMock).toHaveBeenCalled()
  })

  it('leaves shared folder scripts unexecuted for callers without an approved hash', async () => {
    const repo = {
      id: 'repo-folder',
      path: '/workspace/folder-project',
      displayName: 'folder',
      badgeColor: '#000',
      addedAt: 0,
      kind: 'folder' as const,
      worktreeBaseRef: null
    }
    store.getRepos.mockReturnValue([repo])
    store.getRepo.mockReturnValue(repo)
    getEffectiveHooksMock.mockReturnValue({ scripts: { archive: 'exit 23' } })

    const result = await removeWorktreeViaIpc({
      worktreeId: 'repo-folder::/workspace/folder-project/nested'
    })

    expect(result).toEqual({
      archiveHookSkipped: { reason: 'skipped' },
      catalogVersion: anyCatalogVersion
    })
    expect(runResolvedHook).not.toHaveBeenCalled()
    expect(removeWorktreeMock).not.toHaveBeenCalled()
    expect(store.removeWorktreeMeta).toHaveBeenCalled()
  })

  it('refuses a changed folder archive until the exact command is approved', async () => {
    const root = await mkdtemp(join(tmpdir(), 'quirky-folder-archive-'))
    const repo = {
      id: 'repo-folder',
      path: root,
      displayName: 'folder',
      badgeColor: '#000',
      addedAt: 0,
      kind: 'folder' as const,
      worktreeBaseRef: null
    }
    store.getRepos.mockReturnValue([repo])
    store.getRepo.mockReturnValue(repo)
    const worktreeId = `${repo.id}::${root}/nested`
    const command = 'echo approved'
    const hash = (script: string): string => createHash('sha256').update(script).digest('hex')
    getEffectiveHooksMock.mockReturnValue({ scripts: { archive: command } })
    runResolvedHook.mockResolvedValue({ success: true, output: '' })
    try {
      await expect(
        removeWorktreeViaIpc({ worktreeId, approvedFolderArchiveHash: hash('echo previous') })
      ).rejects.toThrow('The folder archive script changed')
      expect(runResolvedHook).not.toHaveBeenCalled()
      expect(store.removeWorktreeMeta).not.toHaveBeenCalled()

      const result = await removeWorktreeViaIpc({
        worktreeId,
        approvedFolderArchiveHash: hash(command)
      })
      expect(result.archiveHookRan).toBe(true)
      expect(runResolvedHook).toHaveBeenCalledExactlyOnceWith(
        'archive',
        root,
        { path: root },
        command,
        expect.objectContaining({ workspace: expect.objectContaining({ id: worktreeId }) })
      )
      expect(removeWorktreeMock).not.toHaveBeenCalled()
      expect(store.removeWorktreeMeta).toHaveBeenCalled()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('does not execute a reviewed archive twice or against a retargeted registration', async () => {
    const root = tmpdir()
    const repo = {
      id: 'archive-folder',
      path: root,
      displayName: 'Scratch folder',
      badgeColor: '#000',
      addedAt: 1,
      kind: 'folder' as const,
      worktreeBaseRef: null
    }
    const worktreeId = `${repo.id}::${root}/scratch`
    let registered = true
    store.getWorktreeMeta.mockImplementation(() =>
      registered ? { displayName: 'Scratch row' } : undefined
    )
    store.removeWorktreeMeta.mockImplementation(() => {
      registered = false
    })
    const command = 'inert-archive-fixture'
    getEffectiveHooksMock.mockReturnValue({ scripts: { archive: command } })
    runResolvedHook.mockResolvedValue({ success: true, output: '' })
    const request = {
      worktreeId,
      approvedFolderArchiveHash: createHash('sha256').update(command).digest('hex'),
      folderArchiveTarget: { folderPath: root, registeredAt: 1 }
    }
    const retargeted = { ...repo, path: join(root, 'retargeted') }
    store.getRepos.mockReturnValue([retargeted])
    store.getRepo.mockReturnValue(retargeted)
    await expect(removeWorktreeViaIpc(request)).rejects.toThrow('The folder or its host changed')
    expect(runResolvedHook).not.toHaveBeenCalled()
    expect(registered).toBe(true)

    store.getRepos.mockReturnValue([repo])
    store.getRepo.mockReturnValue(repo)
    await expect(removeWorktreeViaIpc(request)).resolves.toMatchObject({ archiveHookRan: true })
    await expect(removeWorktreeViaIpc(request)).rejects.toThrow('The folder or its host changed')
    expect(registered).toBe(false)
    expect(runResolvedHook).toHaveBeenCalledTimes(1)
    expect(removeWorktreeMock).not.toHaveBeenCalled()
  })
})
