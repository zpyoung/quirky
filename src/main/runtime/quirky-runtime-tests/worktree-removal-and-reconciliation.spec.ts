import { describe, expect, it, vi } from 'vitest'
import {
  QuirkyRuntimeService,
  assertWorktreeCleanForRemoval,
  closeLocalWatcherForWorktreePathMock,
  computeWorktreePathMock,
  deleteWorktreeHistoryDirMock,
  ensurePathWithinWorkspaceMock,
  findExistingWorktreeSymlinkPathsMock,
  forgetLocalWatcherRemovalSnapshotMock,
  getEffectiveHooks,
  invalidateAuthorizedRootsCacheMock,
  listWorktrees,
  loadHooks,
  registerLocalPtyMemoryRow,
  removeWorktree,
  removeWorktreeLinkedPathsMock,
  restoreLocalWatcherAfterFailedRemovalMock,
  runHook,
  unregisterLocalPtyMemoryRow
} from '../quirky-runtime-test-mocks.spec'
import {
  TEST_REPO_ID,
  TEST_REPO_PATH,
  TEST_WORKTREE_ID,
  TEST_WORKTREE_PATH,
  createStaleRuntimeWorktreeStore,
  store,
  syncSinglePty
} from '../quirky-runtime-test-fixtures.spec'
import { createWorktreeRemovalRuntime } from '../quirky-runtime-test-scenario-builders.spec'
import { getLocalWorktreeScanGeneration } from '../../local-worktree-scan-generation'
import { makeAgentStatusStoreWiring } from '../agent-status-store-wiring.test-fixture'
import { hostWorktreeTarget } from '../../../shared/worktree/host-qualified-identity'

describe('QuirkyRuntimeService', () => {
  it('creates the first terminal by id when duplicate repo entries expose the same path', async () => {
    const runtime = new QuirkyRuntimeService(store)
    const spawn = vi.fn().mockResolvedValue({ id: 'pty-duplicate-path' })
    runtime.setPtyController({
      spawn,
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null
    })
    runtime.setNotifier({
      worktreesChanged: vi.fn(),
      reposChanged: vi.fn(),
      activateWorktree: vi.fn(),
      createTerminal: vi.fn(),
      revealTerminalSession: vi.fn().mockResolvedValue({ tabId: 'tab-duplicate-path' }),
      splitTerminal: vi.fn(),
      renameTerminal: vi.fn(),
      focusTerminal: vi.fn(),
      closeTerminal: vi.fn(),
      sleepWorktree: vi.fn(),
      terminalFitOverrideChanged: vi.fn(),
      terminalDriverChanged: vi.fn()
    })
    runtime.attachWindow(1)

    const duplicatePath = '/tmp/workspaces/runtime-duplicate-terminal'
    const getRepos = vi.spyOn(store, 'getRepos').mockReturnValue([
      {
        id: TEST_REPO_ID,
        path: TEST_REPO_PATH,
        displayName: 'repo',
        badgeColor: 'blue',
        addedAt: 1
      },
      {
        id: 'repo-duplicate-entry',
        path: '/tmp/repo-secondary-worktree',
        displayName: 'repo-secondary-worktree',
        badgeColor: 'red',
        addedAt: 2
      }
    ])
    computeWorktreePathMock.mockReturnValue(duplicatePath)
    ensurePathWithinWorkspaceMock.mockReturnValue(duplicatePath)
    vi.mocked(getEffectiveHooks).mockReturnValue(null)
    vi.mocked(listWorktrees).mockResolvedValue([
      {
        path: duplicatePath,
        head: 'def',
        branch: 'runtime-duplicate-terminal',
        isBare: false,
        isMainWorktree: false
      }
    ])

    try {
      const result = await runtime.createManagedWorktree({
        repoSelector: 'id:repo-1',
        name: 'runtime-duplicate-terminal'
      })

      expect(result.warning).toBeUndefined()
      expect(spawn).toHaveBeenCalledWith(
        expect.objectContaining({
          cwd: duplicatePath,
          worktreeId: result.worktree.id
        })
      )
    } finally {
      getRepos.mockRestore()
    }
  })

  it('resolves an exact path selector when duplicate repo entries expose the same path', async () => {
    const runtime = new QuirkyRuntimeService(store)
    const duplicatePath = '/tmp/workspaces/runtime-duplicate-selector'
    const getRepos = vi.spyOn(store, 'getRepos').mockReturnValue([
      {
        id: TEST_REPO_ID,
        path: TEST_REPO_PATH,
        displayName: 'repo',
        badgeColor: 'blue',
        addedAt: 1
      },
      {
        id: 'repo-duplicate-entry',
        path: '/tmp/repo-secondary-worktree',
        displayName: 'repo-secondary-worktree',
        badgeColor: 'red',
        addedAt: 2
      }
    ])
    vi.mocked(listWorktrees).mockResolvedValue([
      {
        path: duplicatePath,
        head: 'def',
        branch: 'runtime-duplicate-selector',
        isBare: false,
        isMainWorktree: false
      }
    ])

    try {
      const worktree = await runtime.showManagedWorktree(`path:${duplicatePath}`)

      expect(worktree.id).toBe(`${TEST_REPO_ID}::${duplicatePath}`)
      expect(worktree.path).toBe(duplicatePath)
    } finally {
      getRepos.mockRestore()
    }
  })

  it('keeps CLI-created worktrees successful when initial terminal creation fails', async () => {
    const runtime = new QuirkyRuntimeService(store)
    const spawn = vi.fn().mockRejectedValue(new Error('pty unavailable'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    runtime.setPtyController({
      spawn,
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null
    })
    runtime.setNotifier({
      worktreesChanged: vi.fn(),
      reposChanged: vi.fn(),
      activateWorktree: vi.fn(),
      createTerminal: vi.fn(),
      splitTerminal: vi.fn(),
      renameTerminal: vi.fn(),
      focusTerminal: vi.fn(),
      closeTerminal: vi.fn(),
      sleepWorktree: vi.fn(),
      terminalFitOverrideChanged: vi.fn(),
      terminalDriverChanged: vi.fn()
    })
    runtime.attachWindow(1)

    computeWorktreePathMock.mockReturnValue('/tmp/workspaces/runtime-terminal-fail')
    ensurePathWithinWorkspaceMock.mockReturnValue('/tmp/workspaces/runtime-terminal-fail')
    vi.mocked(getEffectiveHooks).mockReturnValue(null)
    vi.mocked(listWorktrees).mockResolvedValue([
      {
        path: '/tmp/workspaces/runtime-terminal-fail',
        head: 'def',
        branch: 'runtime-terminal-fail',
        isBare: false,
        isMainWorktree: false
      }
    ])

    try {
      await expect(
        runtime.createManagedWorktree({
          repoSelector: 'id:repo-1',
          name: 'runtime-terminal-fail'
        })
      ).resolves.toMatchObject({
        worktree: expect.objectContaining({
          path: '/tmp/workspaces/runtime-terminal-fail'
        }),
        warning:
          'Failed to create the initial terminal for /tmp/workspaces/runtime-terminal-fail: pty unavailable'
      })
      expect(spawn).toHaveBeenCalled()
      expect(warn).toHaveBeenCalledWith(
        '[worktree-create] Failed to create the initial terminal for /tmp/workspaces/runtime-terminal-fail: pty unavailable'
      )
    } finally {
      warn.mockRestore()
    }
  })

  it('activates CLI-created worktrees only when explicitly requested', async () => {
    const runtime = new QuirkyRuntimeService(store)
    const activateWorktree = vi.fn()
    runtime.setNotifier({
      worktreesChanged: vi.fn(),
      reposChanged: vi.fn(),
      activateWorktree,
      createTerminal: vi.fn(),
      splitTerminal: vi.fn(),
      renameTerminal: vi.fn(),
      focusTerminal: vi.fn(),
      closeTerminal: vi.fn(),
      sleepWorktree: vi.fn(),
      terminalFitOverrideChanged: vi.fn(),
      terminalDriverChanged: vi.fn()
    })
    runtime.attachWindow(1)

    computeWorktreePathMock.mockReturnValue('/tmp/workspaces/runtime-activate')
    ensurePathWithinWorkspaceMock.mockReturnValue('/tmp/workspaces/runtime-activate')
    vi.mocked(getEffectiveHooks).mockReturnValue(null)
    vi.mocked(listWorktrees).mockResolvedValueOnce([
      {
        path: '/tmp/workspaces/runtime-activate',
        head: 'def',
        branch: 'runtime-activate',
        isBare: false,
        isMainWorktree: false
      }
    ])

    await runtime.createManagedWorktree({
      repoSelector: 'id:repo-1',
      name: 'runtime-activate',
      activate: true
    })

    expect(activateWorktree).toHaveBeenCalledWith(
      'repo-1',
      expect.any(String),
      undefined,
      undefined,
      undefined
    )
  })

  it('stamps createdAt alongside lastActivityAt so CLI-created worktrees get the Recent-sort grace window', async () => {
    // Why: without createdAt, ambient PTY bumps in other worktrees can push the new one below them in Recent sort.
    const runtime = new QuirkyRuntimeService(store)
    runtime.setNotifier({
      worktreesChanged: vi.fn(),
      reposChanged: vi.fn(),
      activateWorktree: vi.fn(),
      createTerminal: vi.fn(),
      splitTerminal: vi.fn(),
      renameTerminal: vi.fn(),
      focusTerminal: vi.fn(),
      closeTerminal: vi.fn(),
      sleepWorktree: vi.fn(),
      terminalFitOverrideChanged: vi.fn(),
      terminalDriverChanged: vi.fn()
    })
    runtime.attachWindow(1)

    computeWorktreePathMock.mockReturnValue('/tmp/workspaces/runtime-grace')
    ensurePathWithinWorkspaceMock.mockReturnValue('/tmp/workspaces/runtime-grace')
    vi.mocked(getEffectiveHooks).mockReturnValue({ scripts: {} })
    vi.mocked(listWorktrees).mockResolvedValueOnce([
      {
        path: '/tmp/workspaces/runtime-grace',
        head: 'def',
        branch: 'runtime-grace',
        isBare: false,
        isMainWorktree: false
      }
    ])

    const before = Date.now()
    const result = await runtime.createManagedWorktree({
      repoSelector: 'id:repo-1',
      name: 'runtime-grace'
    })
    const after = Date.now()

    expect(result.worktree.createdAt).toBeDefined()
    expect(result.worktree.createdAt).toBeGreaterThanOrEqual(before)
    expect(result.worktree.createdAt).toBeLessThanOrEqual(after)
    // Both fields must share the same now so grace-window math (max(lastActivityAt, createdAt + GRACE_MS)) is well-defined.
    expect(result.worktree.createdAt).toBe(result.worktree.lastActivityAt)
  })

  it('skips archive hooks for CLI worktree removal by default', async () => {
    const runtime = createWorktreeRemovalRuntime()
    vi.mocked(getEffectiveHooks).mockReturnValue({
      scripts: {
        archive: 'pnpm worktree:archive'
      }
    })
    vi.mocked(removeWorktree).mockResolvedValue({})

    const result = await runtime.removeManagedWorktree(TEST_WORKTREE_ID)

    expect(runHook).not.toHaveBeenCalled()
    expect(removeWorktree).toHaveBeenCalledWith(
      TEST_REPO_PATH,
      TEST_WORKTREE_PATH,
      false,
      expect.objectContaining({
        knownRemovedWorktree: expect.objectContaining({ path: TEST_WORKTREE_PATH })
      })
    )
    expect(deleteWorktreeHistoryDirMock).toHaveBeenCalledWith(TEST_WORKTREE_ID)
    expect(invalidateAuthorizedRootsCacheMock).toHaveBeenCalledWith(store, TEST_REPO_ID)
    expect(result.warning).toBe(
      `quirky.yaml archive hook skipped for ${TEST_WORKTREE_PATH}; pass --run-hooks to run it.`
    )
  })

  it('retires the removed worktree agent status rows from the host store', async () => {
    const statusWiring = makeAgentStatusStoreWiring()
    const runtime = createWorktreeRemovalRuntime(store, statusWiring.deps)
    statusWiring.statusStore.ingestTerminalStatus({
      paneKey: 'tab-removed:11111111-1111-4111-8111-111111111111',
      tabId: 'tab-removed',
      worktreeId: TEST_WORKTREE_ID,
      connectionId: null,
      payload: { state: 'working', prompt: 'stranded', agentType: 'codex' }
    })
    vi.mocked(removeWorktree).mockResolvedValue({})

    await runtime.removeManagedWorktree(TEST_WORKTREE_ID)

    expect(statusWiring.statusStore.getStatusSnapshot()).toEqual([])
    statusWiring.statusStore.stop()
  })

  it('retires a deleted SSH folder workspace agent status rows', async () => {
    const statusWiring = makeAgentStatusStoreWiring()
    const folderStore = {
      ...store,
      getFolderWorkspaces: () => [{ id: 'ws-1', folderPath: '/srv/app', connectionId: 'user@box' }],
      removeFolderWorkspace: () => true
    }
    const runtime = createWorktreeRemovalRuntime(folderStore, statusWiring.deps)
    statusWiring.statusStore.ingestRemote(
      {
        paneKey: 'tab-folder:11111111-1111-4111-8111-111111111111',
        tabId: 'tab-folder',
        worktreeId: 'folder:ws-1',
        payload: { state: 'working', prompt: 'stranded', agentType: 'codex' }
      },
      'user@box'
    )

    await runtime.deleteFolderWorkspace('ws-1')

    expect(statusWiring.statusStore.getStatusSnapshot()).toEqual([])
    statusWiring.statusStore.stop()
  })

  it('passes project shared links through the runtime removal preflight and cleanup', async () => {
    const runtime = createWorktreeRemovalRuntime()
    vi.mocked(loadHooks).mockReturnValue({
      scripts: {},
      worktree: { sharedDirectories: ['node_modules'] }
    })
    findExistingWorktreeSymlinkPathsMock.mockResolvedValue(['node_modules'])
    vi.mocked(removeWorktree).mockResolvedValue({})

    await runtime.removeManagedWorktree(TEST_WORKTREE_ID)

    expect(findExistingWorktreeSymlinkPathsMock).toHaveBeenCalledWith(TEST_WORKTREE_PATH, [
      'node_modules'
    ])
    expect(assertWorktreeCleanForRemoval).toHaveBeenCalledWith(TEST_WORKTREE_PATH, false, {
      ignoredUntrackedPaths: ['node_modules']
    })
    expect(removeWorktreeLinkedPathsMock).toHaveBeenCalledWith(TEST_WORKTREE_PATH, ['node_modules'])
  })

  it('forgets exact-id orphan metadata when the parent repo is already gone', async () => {
    const { runtimeStore, removeWorktreeMeta } = createStaleRuntimeWorktreeStore(TEST_WORKTREE_ID, {
      hostId: 'runtime:env-1'
    })
    const orphanStore = {
      ...runtimeStore,
      getRepos: () => [],
      getRepo: () => undefined
    }
    const runtime = createWorktreeRemovalRuntime(orphanStore)

    // Nothing left the disk, so non-desktop callers must be able to tell "forgotten" from "deleted".
    await expect(runtime.removeManagedWorktree(TEST_WORKTREE_ID)).resolves.toEqual({
      warning: expect.stringContaining(TEST_WORKTREE_PATH)
    })

    expect(removeWorktreeMeta).toHaveBeenCalledWith(
      hostWorktreeTarget({ id: TEST_WORKTREE_ID, hostId: 'runtime:env-1' })
    )
    expect(deleteWorktreeHistoryDirMock).toHaveBeenCalledWith(TEST_WORKTREE_ID)
    expect(invalidateAuthorizedRootsCacheMock).toHaveBeenCalled()
    expect(removeWorktree).not.toHaveBeenCalled()
    // Nothing is deleted on disk here, so the surviving directory's watchers must still be released.
    expect(closeLocalWatcherForWorktreePathMock).toHaveBeenCalledWith(
      TEST_WORKTREE_PATH,
      expect.objectContaining({ remainingMs: expect.any(Function) })
    )
    // Regression: the directory survives, so its watchers must be restored rather than forgotten.
    expect(restoreLocalWatcherAfterFailedRemovalMock).toHaveBeenCalledWith(TEST_WORKTREE_PATH)
    expect(forgetLocalWatcherRemovalSnapshotMock).not.toHaveBeenCalled()
  })

  it('scopes a runtime-host orphan PTY sweep to its environment, not the local host', async () => {
    const { runtimeStore } = createStaleRuntimeWorktreeStore(TEST_WORKTREE_ID, {
      hostId: 'runtime:env-1'
    })
    const orphanStore = {
      ...runtimeStore,
      getRepos: () => [],
      getRepo: () => undefined
    }
    const localProvider = {
      listProcesses: vi.fn(async () => [{ id: `${TEST_WORKTREE_ID}@@1` }]),
      shutdown: vi.fn(async () => {})
    }
    const runtime = new QuirkyRuntimeService(orphanStore as never, undefined, {
      getLocalProvider: () => localProvider as never
    })
    const stopAndWait = vi.fn().mockResolvedValue(true)
    runtime.setPtyController({
      write: () => true,
      kill: () => true,
      stopAndWait,
      getForegroundProcess: async () => null
    })
    syncSinglePty(runtime, 'local-pty-1')
    runtime.registerPty('local-pty-1', TEST_WORKTREE_ID)
    registerLocalPtyMemoryRow({
      ptyId: 'local-pty-1',
      worktreeId: TEST_WORKTREE_ID,
      sessionId: null,
      paneKey: null,
      pid: null
    })

    try {
      await runtime.removeManagedWorktree(TEST_WORKTREE_ID)
    } finally {
      unregisterLocalPtyMemoryRow('local-pty-1')
    }

    // Regression: `repoId::path` collides across hosts, so a runtime-owned orphan
    // must never kill the live PTYs of a same-id LOCAL workspace.
    expect(localProvider.listProcesses).not.toHaveBeenCalled()
    expect(localProvider.shutdown).not.toHaveBeenCalled()
    expect(stopAndWait).not.toHaveBeenCalled()
  })

  it('fails closed before teardown when a qualified target loses its host owner', async () => {
    const { runtimeStore, removeWorktreeMeta } = createStaleRuntimeWorktreeStore(TEST_WORKTREE_ID, {
      hostId: 'local'
    })
    const orphanStore = {
      ...runtimeStore,
      getRepos: () => [],
      getRepo: () => undefined
    }
    const localProvider = {
      listProcesses: vi.fn(async () => [{ id: `${TEST_WORKTREE_ID}@@1` }]),
      shutdown: vi.fn(async () => {})
    }
    const runtime = new QuirkyRuntimeService(orphanStore as never, undefined, {
      getLocalProvider: () => localProvider as never
    })
    const stopAndWait = vi.fn().mockResolvedValue(true)
    runtime.setPtyController({
      write: () => true,
      kill: () => true,
      stopAndWait,
      getForegroundProcess: async () => null
    })
    syncSinglePty(runtime, 'local-pty-1')
    runtime.registerPty('local-pty-1', TEST_WORKTREE_ID)
    const internals = runtime as unknown as {
      resolveWorktreeRemovalTarget: () => Promise<{
        id: string
        repoId: string
        path: string
      }>
    }
    internals.resolveWorktreeRemovalTarget = vi.fn().mockResolvedValue({
      id: TEST_WORKTREE_ID,
      repoId: TEST_REPO_ID,
      path: TEST_WORKTREE_PATH
    })

    await expect(
      runtime.removeManagedWorktree(TEST_WORKTREE_ID, {
        force: false,
        runHooks: false,
        allowUnverifiedPtyStop: false,
        hostId: 'runtime:env-b'
      })
    ).rejects.toThrow('no longer belongs to runtime:env-b')

    expect(localProvider.listProcesses).not.toHaveBeenCalled()
    expect(localProvider.shutdown).not.toHaveBeenCalled()
    expect(stopAndWait).not.toHaveBeenCalled()
    expect(removeWorktreeMeta).not.toHaveBeenCalled()
    expect(closeLocalWatcherForWorktreePathMock).not.toHaveBeenCalled()
  })

  it('still sweeps the local host for an ownerless orphan', async () => {
    const { runtimeStore } = createStaleRuntimeWorktreeStore(TEST_WORKTREE_ID)
    const orphanStore = {
      ...runtimeStore,
      getRepos: () => [],
      getRepo: () => undefined
    }
    const localProvider = {
      listProcesses: vi.fn(async () => []),
      shutdown: vi.fn(async () => {})
    }
    const runtime = new QuirkyRuntimeService(orphanStore as never, undefined, {
      getLocalProvider: () => localProvider as never
    })
    const stopAndWait = vi.fn().mockResolvedValue(true)
    runtime.setPtyController({
      write: () => true,
      kill: () => true,
      stopAndWait,
      getForegroundProcess: async () => null
    })
    syncSinglePty(runtime, 'local-pty-1')
    runtime.registerPty('local-pty-1', TEST_WORKTREE_ID)

    await runtime.removeManagedWorktree(TEST_WORKTREE_ID)

    expect(localProvider.listProcesses).toHaveBeenCalled()
    expect(stopAndWait).toHaveBeenCalledWith('local-pty-1', expect.anything())
  })

  it('restores rather than forgets watchers for the orphan directory that survives', async () => {
    const { runtimeStore } = createStaleRuntimeWorktreeStore(TEST_WORKTREE_ID, {
      hostId: 'runtime:env-1'
    })
    const orphanStore = {
      ...runtimeStore,
      getRepos: () => [],
      getRepo: () => undefined
    }
    const runtime = createWorktreeRemovalRuntime(orphanStore)

    await runtime.removeManagedWorktree(TEST_WORKTREE_ID)

    // Regression: the gate must finish(false) — forgetting watchers would silently deafen a
    // folder workspace or File Explorer pane rooted at this still-present directory.
    expect(closeLocalWatcherForWorktreePathMock).toHaveBeenCalledWith(
      TEST_WORKTREE_PATH,
      expect.objectContaining({ remainingMs: expect.any(Function) })
    )
    expect(restoreLocalWatcherAfterFailedRemovalMock).toHaveBeenCalledWith(TEST_WORKTREE_PATH)
    expect(forgetLocalWatcherRemovalSnapshotMock).not.toHaveBeenCalled()
    expect(removeWorktree).not.toHaveBeenCalled()
  })

  // A headless host has no window notifier, so the removal itself must move the generation the
  // runtime listing witnesses; otherwise a listing the delete overtook publishes the removed row.
  it('moves the scan generation the runtime listing witnesses once the worktree is removed', async () => {
    const runtime = createWorktreeRemovalRuntime()
    vi.mocked(removeWorktree).mockResolvedValue({})
    const before = getLocalWorktreeScanGeneration(TEST_REPO_ID)

    await runtime.removeManagedWorktree(TEST_WORKTREE_ID)

    expect(removeWorktree).toHaveBeenCalled()
    expect(getLocalWorktreeScanGeneration(TEST_REPO_ID)).not.toBe(before)
  })

  it('moves the scan generation before the first step after git worktree remove', async () => {
    const runtime = createWorktreeRemovalRuntime()
    const witness: { during?: number; after?: number } = {}
    vi.mocked(removeWorktree).mockImplementationOnce(async () => {
      witness.during = getLocalWorktreeScanGeneration(TEST_REPO_ID)
      return {}
    })
    // Why the watcher gate: releasing it is the first awaited step after the git removal.
    vi.spyOn(runtime, 'acquireFileWatcherRemoval').mockResolvedValue({
      finish: vi.fn(async () => {
        witness.after ??= getLocalWorktreeScanGeneration(TEST_REPO_ID)
      })
    })

    await runtime.removeManagedWorktree(TEST_WORKTREE_ID)

    expect(witness.after).toBeGreaterThan(witness.during ?? Infinity)
  })
})
