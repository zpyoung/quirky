import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { persistRuntimeManagedWorktreeSortOrder } from '../runtime/runtime-managed-worktree-metadata'
import type { Repo } from '../../shared/repo-types'
import {
  resolveRuntimeGitHubWorktreeBase,
  type RuntimeGitHubWorktreeBaseArgs
} from '../runtime/runtime-github-worktree-base'
import { REVIEW_HEAD_FETCH_TIMEOUT_MS } from '../../shared/review-head-tracking-ref'
import type { DiffComment } from '../../shared/diff-comment-types'
import {
  handleMock,
  removeHandlerMock,
  listWorktreesMock,
  addWorktreeMock,
  getPullRequestPushTargetMock,
  gitExecFileAsyncMock
} from './worktrees-test-module-mocks'
import { handlers, harnessRepo, setupWorktreeHandlers, store } from './worktrees-test-harness'
import { mergeWorktreeMetaForWrite } from '../persistence/loading-store/worktree-meta-write-normalization'
import type { WorktreeMeta } from '../../shared/worktree/meta-types'
import {
  ORIGIN_HEAD_COMPONENT,
  ORIGIN_REMOTE_URL,
  makeWorktreeMeta
} from './worktrees-test-fixtures'
import type { WorktreeRuntimeStub } from './worktrees-test-runtime-stub'
import {
  hostWorktreeTarget,
  type HostWorktreeTarget
} from '../../shared/worktree/host-qualified-identity'

const WORKTREE_HANDLER_CHANNELS = [
  'worktrees:listAll',
  'worktrees:list',
  'worktrees:listDetected',
  'worktrees:listKnownForExecutionHost',
  'worktrees:forgetRemovedForExecutionHost',
  'worktrees:cancelListDetected',
  'worktrees:create',
  'worktrees:adoptProvisionedRoot',
  'worktrees:remove',
  'worktrees:previewNestedRemoval',
  'worktrees:forgetLocal',
  'worktrees:forceDeletePreservedBranch',
  'worktrees:updateMeta',
  'worktrees:getBranchRenameFailureOutput',
  'hooks:createIssueCommandRunner'
] as const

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
vi.mock('../hooks', async () => (await import('./worktrees-test-module-mocks')).hooksModuleMock())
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

describe('registerWorktreeHandlers', () => {
  let runtimeStub: WorktreeRuntimeStub

  beforeEach(() => {
    runtimeStub = setupWorktreeHandlers()
  })

  const resolvePrBase = (
    args: Omit<RuntimeGitHubWorktreeBaseArgs, 'repoSelector'> & { repoId: string }
  ) =>
    resolveRuntimeGitHubWorktreeBase(
      { ...args, repoSelector: `id:${args.repoId}` },
      {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the resolver reads only the store members the harness stubs.
        store: store as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each case seeds the row getRepo answers with.
        resolveRepo: async () => store.getRepo(args.repoId) as Repo
      }
    )

  it('clears the branch rename failure-output handler before re-registering IPC handlers', () => {
    expect(removeHandlerMock).toHaveBeenCalledWith('worktrees:getBranchRenameFailureOutput')
    expect(handlers['worktrees:getBranchRenameFailureOutput']).toBeDefined()
  })

  it('removes exactly the installed channel set before installing the first handler', () => {
    const removedChannels = removeHandlerMock.mock.calls.map(([channel]) => channel)
    const installedChannels = handleMock.mock.calls.map(([channel]) => channel)

    expect(new Set(removedChannels)).toEqual(new Set(WORKTREE_HANDLER_CHANNELS))
    expect(new Set(removedChannels)).toEqual(new Set(installedChannels))
    expect(new Set(installedChannels)).toEqual(new Set(WORKTREE_HANDLER_CHANNELS))
    expect(removedChannels).toHaveLength(WORKTREE_HANDLER_CHANNELS.length)
    expect(installedChannels).toHaveLength(WORKTREE_HANDLER_CHANNELS.length)
    expect(Math.max(...removeHandlerMock.mock.invocationCallOrder)).toBeLessThan(
      Math.min(...handleMock.mock.invocationCallOrder)
    )
  })

  it('persistSortOrder only reorders existing worktrees and never mints meta for a stale id', () => {
    const liveId = 'repo-1::/workspace/repo'
    const staleId = 'removed-repo::/workspace/gone'
    // Only the live worktree has meta; the stale id (e.g. a removed repo the
    // renderer still lists) has none and must be skipped, not created.
    store.getWorktreeMeta.mockImplementation((id: string) =>
      id === liveId ? ({ instanceId: 'x' } as never) : undefined
    )

    persistRuntimeManagedWorktreeSortOrder({
      orderedIds: [liveId, staleId],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a reorder reads only the store members the harness stubs.
      store: store as never,
      invalidateResolved: () => {},
      notifyChanged: () => {}
    })

    const orderedTargets = store.setWorktreeMeta.mock.calls.map((call) => call[0].id)
    expect(orderedTargets).toContain(liveId)
    expect(orderedTargets).not.toContain(staleId)
  })

  it('strips Quirky provenance fields from renderer metadata updates', () => {
    store.setWorktreeMeta.mockImplementation((_target: HostWorktreeTarget, meta) => meta)

    const result = handlers['worktrees:updateMeta'](null, {
      worktreeId: 'repo-1::/workspace/feature-wt',
      updates: {
        comment: 'keep me',
        isPinned: true,
        quirkyCreatedAt: 123,
        quirkyCreationSource: 'desktop',
        quirkyCreationWorkspaceLayout: { path: '/workspace', nestWorkspaces: false }
      }
    })

    expect(store.setWorktreeMeta).toHaveBeenCalledWith(
      hostWorktreeTarget({ id: 'repo-1::/workspace/feature-wt', hostId: 'local' }),
      { comment: 'keep me', isPinned: true }
    )
    expect(result).toMatchObject({ comment: 'keep me', isPinned: true })
  })
  it('routes metadata updates through the explicitly selected host', () => {
    store.setWorktreeMeta.mockImplementation((_target: HostWorktreeTarget, meta) => meta)

    const result = handlers['worktrees:updateMeta'](null, {
      worktreeId: 'repo-1::/workspace/feature-wt',
      executionHostId: 'ssh:build-box',
      updates: { comment: 'remote note' }
    })

    expect(store.setWorktreeMeta).toHaveBeenCalledExactlyOnceWith(
      hostWorktreeTarget({ id: 'repo-1::/workspace/feature-wt', hostId: 'ssh:build-box' }),
      { comment: 'remote note' }
    )
    expect(result).toMatchObject({ comment: 'remote note' })
  })

  it('updates the selected host’s note ids without replacing another device’s notes', () => {
    const worktreeId = 'repo-1::/workspace/feature-wt'
    const note = (id: string, body: string): DiffComment => ({
      id,
      body,
      worktreeId,
      filePath: 'readme.md',
      lineNumber: 1,
      createdAt: 1,
      side: 'modified'
    })
    const phoneNote = note('phone', 'from another device')
    const edited = note('edited', 'updated')
    store.getWorktreeMetaForHost.mockImplementation((_id, hostId) =>
      hostId === 'ssh:build-box'
        ? { diffComments: [phoneNote, note('edited', 'old'), note('gone', 'removed')] }
        : { diffComments: [note('twin', 'different copy')] }
    )
    store.setWorktreeMeta.mockImplementation((_target: HostWorktreeTarget, meta) => meta)

    const result = handlers['worktrees:updateMeta'](null, {
      worktreeId,
      executionHostId: 'ssh:build-box',
      updates: {},
      diffCommentChanges: { upsert: [edited], remove: ['gone'] }
    })

    expect(store.setWorktreeMeta).toHaveBeenCalledExactlyOnceWith(
      hostWorktreeTarget({ id: worktreeId, hostId: 'ssh:build-box' }),
      { diffComments: [phoneNote, edited] }
    )
    expect(result).toMatchObject({ diffComments: [phoneNote, edited] })
  })

  it('rejects malformed execution-host identities at the IPC boundary', () => {
    expect(() =>
      handlers['worktrees:updateMeta'](null, {
        worktreeId: 'repo-1::/workspace/feature-wt',
        executionHostId: 'container:untrusted',
        updates: { comment: 'must not write' }
      })
    ).toThrow('Invalid execution host identity.')

    expect(store.setWorktreeMeta).not.toHaveBeenCalled()
  })

  it('pushes a remote-client invalidation for renames but not read-state updates', () => {
    store.setWorktreeMeta.mockImplementation((_target: HostWorktreeTarget, meta) => meta)

    handlers['worktrees:updateMeta'](null, {
      worktreeId: 'repo-1::/workspace/feature-wt',
      updates: { isUnread: false }
    })
    // Why: per-click isUnread writes must stay event-free (PR #209), while a rename must reach paired remote clients that no longer poll for titles.
    expect(runtimeStub.notifyWorktreesChangedForRemoteClients).not.toHaveBeenCalled()

    handlers['worktrees:updateMeta'](null, {
      worktreeId: 'repo-1::/workspace/feature-wt',
      updates: { displayName: 'Renamed workspace' }
    })
    expect(runtimeStub.notifyWorktreesChangedForRemoteClients).toHaveBeenCalledWith('repo-1')
  })

  describe('a folder workspace removed while its terminal is still bound (#22712)', () => {
    const folderRepo = { ...harnessRepo, kind: 'folder' as const }
    const workspaceId = `${harnessRepo.id}::${harnessRepo.path}::workspace:0b6f6d2e-1c1d-4c55-9a51-3f1c0f4f2a10`

    // Backs the store mocks with one meta table so writes, removal and listing see the same rows.
    function useFolderMetaTable(): Record<string, WorktreeMeta> {
      const table: Record<string, WorktreeMeta> = {}
      store.getRepo.mockReturnValue(folderRepo)
      store.getRepos.mockReturnValue([folderRepo])
      store.getWorktreeMeta.mockImplementation((id: string) => table[id])
      store.getAllWorktreeMeta.mockImplementation(() => table)
      store.setWorktreeMeta.mockImplementation(
        ({ id }: HostWorktreeTarget, meta: Partial<WorktreeMeta>) => {
          table[id] = mergeWorktreeMetaForWrite(table[id], meta)
          return table[id]
        }
      )
      store.removeWorktreeMeta.mockImplementation(({ id }: HostWorktreeTarget) => {
        delete table[id]
      })
      table[workspaceId] = mergeWorktreeMetaForWrite(undefined, {
        displayName: 'Feature work',
        createdAt: 1
      })
      return table
    }

    it('does not bring the workspace back as a blank row when the terminal reports activity', async () => {
      const table = useFolderMetaTable()

      await handlers['worktrees:remove'](null, { worktreeId: workspaceId })
      expect(table[workspaceId]).toBeUndefined()
      // The renderer still lists the row until its teardown runs, so a PTY reattach in that
      // window stamps activity on the removed id (bumpWorktreeActivity -> updateMeta).
      handlers['worktrees:updateMeta'](null, {
        worktreeId: workspaceId,
        updates: { lastActivityAt: 2 }
      })
      handlers['worktrees:updateMeta'](null, {
        worktreeId: workspaceId,
        executionHostId: 'local',
        updates: { isUnread: true }
      })

      const rows = await handlers['worktrees:list'](null, { repoId: folderRepo.id })
      expect(rows).not.toContainEqual(expect.objectContaining({ id: workspaceId }))
      expect(table[workspaceId]).toBeUndefined()
    })

    it('refuses the write when a same-id owner on another host sits at a different path', () => {
      const table = useFolderMetaTable()
      delete table[workspaceId]
      const otherOwner = { ...folderRepo, path: '/elsewhere/repo' }
      store.getRepo.mockReturnValue(otherOwner)
      store.getRepos.mockReturnValue([otherOwner, folderRepo])

      handlers['worktrees:updateMeta'](null, {
        worktreeId: workspaceId,
        executionHostId: 'ssh:build-box',
        updates: { lastActivityAt: 2 }
      })

      expect(table[workspaceId]).toBeUndefined()
    })

    it('still persists metadata updates for a folder workspace that exists', () => {
      const table = useFolderMetaTable()

      handlers['worktrees:updateMeta'](null, {
        worktreeId: workspaceId,
        updates: { lastActivityAt: 2 }
      })

      expect(table[workspaceId]).toMatchObject({ displayName: 'Feature work', lastActivityAt: 2 })
    })
  })

  it('persists display-name provenance at the host boundary', () => {
    store.setWorktreeMeta.mockImplementation((_target: HostWorktreeTarget, meta) => meta)

    handlers['worktrees:updateMeta'](null, {
      worktreeId: 'repo-1::/workspace/feature-wt',
      updates: { displayName: 'Agent label' }
    })

    expect(store.setWorktreeMeta).toHaveBeenCalledWith(
      hostWorktreeTarget({ id: 'repo-1::/workspace/feature-wt', hostId: 'local' }),
      expect.objectContaining({ displayName: 'Agent label', displayNameIsPinned: true })
    )
  })

  it('does not trust renderer-authored automation provenance during local create', async () => {
    store.setWorktreeMeta.mockImplementation((_target: HostWorktreeTarget, meta) => meta)
    listWorktreesMock.mockResolvedValue([
      {
        path: '/workspace/improve-dashboard',
        head: 'abc123',
        branch: 'improve-dashboard',
        isBare: false,
        isMainWorktree: false
      }
    ])

    await handlers['worktrees:create'](null, {
      repoId: 'repo-1',
      name: 'improve-dashboard',
      automationProvenance: {
        kind: 'created-by-automation',
        automationId: 'automation-1',
        automationNameSnapshot: 'Forged',
        automationRunId: 'run-1',
        automationRunTitleSnapshot: 'Forged run',
        createdAt: 123,
        executionTargetType: 'local',
        executionTargetId: 'local',
        projectId: 'repo-1'
      }
    })

    const persistedMeta = store.setWorktreeMeta.mock.calls.find(
      ([target]) => target.id === 'repo-1::/workspace/improve-dashboard'
    )?.[1]
    expect(persistedMeta).toBeDefined()
    expect(persistedMeta).not.toHaveProperty('automationProvenance')
  })

  it('persists a sanitized artifact title as the worktree display name', async () => {
    listWorktreesMock.mockResolvedValue([
      {
        path: '/workspace/improve-dashboard',
        head: 'abc123',
        branch: 'improve-dashboard',
        isBare: false,
        isMainWorktree: false
      }
    ])
    store.setWorktreeMeta.mockImplementation((_target: HostWorktreeTarget, meta) => meta)

    const result = await handlers['worktrees:create'](null, {
      repoId: 'repo-1',
      name: 'improve-dashboard',
      displayName: '  Fix: dashboards\nfor PRs\u0000  '
    })

    expect(store.setWorktreeMeta).toHaveBeenCalledWith(
      hostWorktreeTarget({ id: 'repo-1::/workspace/improve-dashboard', hostId: 'local' }),
      expect.objectContaining({
        displayName: 'Fix: dashboards for PRs'
      })
    )
    expect(result).toMatchObject({
      worktree: expect.objectContaining({
        displayName: 'Fix: dashboards for PRs'
      })
    })
  })

  it('pins a legacy name-only user create when the branch matches', async () => {
    listWorktreesMock.mockResolvedValue([
      {
        path: '/workspace/feature',
        head: 'abc123',
        branch: 'feature',
        isBare: false,
        isMainWorktree: false
      }
    ])
    store.setWorktreeMeta.mockImplementation((_target: HostWorktreeTarget, meta) => meta)

    await handlers['worktrees:create'](null, {
      repoId: 'repo-1',
      name: 'feature'
    })

    expect(store.setWorktreeMeta).toHaveBeenCalledWith(
      hostWorktreeTarget({ id: 'repo-1::/workspace/feature', hostId: 'local' }),
      expect.objectContaining({ displayName: 'feature', displayNameIsPinned: true })
    )
  })

  it('assigns tags with a local create, and refuses a bad name before the checkout', async () => {
    const assignWorktreeTags = vi.fn(() => ['Api', 'Urgent'])
    Object.assign(store, { assignWorktreeTags })
    onTestFinished(() => void Reflect.deleteProperty(store, 'assignWorktreeTags'))
    listWorktreesMock.mockResolvedValue([
      {
        path: '/workspace/tagged',
        head: 'abc123',
        branch: 'tagged',
        isBare: false,
        isMainWorktree: false
      }
    ])
    store.setWorktreeMeta.mockImplementation((_target: HostWorktreeTarget, meta) => meta)

    await expect(
      handlers['worktrees:create'](null, { repoId: 'repo-1', name: 'tagged', tags: ['ok', ' '] })
    ).rejects.toThrow('invalid_tag_name')
    expect(addWorktreeMock).not.toHaveBeenCalled()

    const result = await handlers['worktrees:create'](null, {
      repoId: 'repo-1',
      name: 'tagged',
      tags: ['urgent', 'api']
    })
    expect(assignWorktreeTags).toHaveBeenCalledExactlyOnceWith(undefined, {
      add: ['urgent', 'api']
    })
    expect(result).toMatchObject({ worktree: { tags: ['Api', 'Urgent'] } })
  })

  it('persists linked issue and PR metadata during local create', async () => {
    listWorktreesMock.mockResolvedValue([
      {
        path: '/workspace/improve-dashboard',
        head: 'abc123',
        branch: 'improve-dashboard',
        isBare: false,
        isMainWorktree: false
      }
    ])
    store.setWorktreeMeta.mockImplementation((_target: HostWorktreeTarget, meta) => meta)

    const result = await handlers['worktrees:create'](null, {
      repoId: 'repo-1',
      name: 'improve-dashboard',
      linkedIssue: 123,
      linkedPR: 456,
      linkedLinearIssue: 'ENG-123',
      manualOrder: 123_456
    })

    expect(store.setWorktreeMeta).toHaveBeenCalledWith(
      hostWorktreeTarget({ id: 'repo-1::/workspace/improve-dashboard', hostId: 'local' }),
      expect.objectContaining({
        linkedIssue: 123,
        linkedPR: 456,
        linkedLinearIssue: 'ENG-123',
        manualOrder: 123_456
      })
    )
    expect(result).toMatchObject({
      worktree: expect.objectContaining({
        linkedIssue: 123,
        linkedPR: 456,
        linkedLinearIssue: 'ENG-123',
        manualOrder: 123_456
      })
    })
  })

  it('persists the selected creation agent during local create', async () => {
    listWorktreesMock.mockResolvedValue([
      {
        path: '/workspace/improve-dashboard',
        head: 'abc123',
        branch: 'improve-dashboard',
        isBare: false,
        isMainWorktree: false
      }
    ])
    store.setWorktreeMeta.mockImplementation((_target: HostWorktreeTarget, meta) => meta)

    const result = await handlers['worktrees:create'](null, {
      repoId: 'repo-1',
      name: 'improve-dashboard',
      createdWithAgent: 'codex'
    })

    expect(store.setWorktreeMeta).toHaveBeenCalledWith(
      hostWorktreeTarget({ id: 'repo-1::/workspace/improve-dashboard', hostId: 'local' }),
      expect.objectContaining({
        createdWithAgent: 'codex'
      })
    )
    expect(result).toMatchObject({
      worktree: expect.objectContaining({
        createdWithAgent: 'codex'
      })
    })
  })

  // Was "configures a PR push target during local create": create used to mint the
  // fork remote up front. It now defers to first sync (#17828); the minting itself is
  // covered by worktree-remote-push-target-materialization.test.ts.
  it('defers the fork-PR remote during local create and persists the target unmaterialized', async () => {
    listWorktreesMock.mockResolvedValue([
      {
        path: '/workspace/improve-dashboard',
        head: 'abc123',
        branch: 'refs/heads/improve-dashboard',
        isBare: false,
        isMainWorktree: false
      }
    ])
    store.setWorktreeMeta.mockImplementation((_target: HostWorktreeTarget, meta) => meta)

    await handlers['worktrees:create'](null, {
      repoId: 'repo-1',
      name: 'improve-dashboard',
      pushTarget: {
        remoteName: 'pr-prateek-quirky',
        branchName: 'prateek/fix-sidebar-agents-toggle',
        remoteUrl: 'git@github.com:prateek/quirky.git'
      }
    })

    expect(gitExecFileAsyncMock).not.toHaveBeenCalledWith(
      [
        'remote',
        'add',
        '-t',
        'prateek/fix-sidebar-agents-toggle',
        '--no-tags',
        'pr-prateek-quirky',
        'git@github.com:prateek/quirky.git'
      ],
      { cwd: '/workspace/repo' }
    )
    expect(gitExecFileAsyncMock).not.toHaveBeenCalledWith(
      [
        'fetch',
        'pr-prateek-quirky',
        '+refs/heads/prateek/fix-sidebar-agents-toggle*:refs/remotes/pr-prateek-quirky/prateek/fix-sidebar-agents-toggle*'
      ],
      { cwd: '/workspace/repo' }
    )
    // Upstream can only be set once the remote exists, so it defers with the remote.
    expect(gitExecFileAsyncMock).not.toHaveBeenCalledWith(
      [
        'branch',
        '--set-upstream-to',
        'pr-prateek-quirky/prateek/fix-sidebar-agents-toggle',
        'improve-dashboard'
      ],
      { cwd: '/workspace/improve-dashboard' }
    )
    // Exact object, not objectContaining: `remoteCreated` must stay absent until
    // something actually mints the remote.
    expect(store.setWorktreeMeta).toHaveBeenCalledWith(
      hostWorktreeTarget({ id: 'repo-1::/workspace/improve-dashboard', hostId: 'local' }),
      expect.objectContaining({
        pushTarget: {
          remoteName: 'pr-prateek-quirky',
          branchName: 'prateek/fix-sidebar-agents-toggle',
          remoteUrl: 'git@github.com:prateek/quirky.git'
        }
      })
    )
  })

  // Was "keeps the Quirky-created marker ...": create used to inherit the marker while
  // minting. With minting deferred (#17828) create must not claim ownership it has not
  // earned; marker inheritance now happens at materialization and is covered by
  // worktree-push-target-setup.test.ts.
  it('does not claim the Quirky-created marker at create when a sibling worktree minted the fork remote', async () => {
    listWorktreesMock.mockResolvedValue([
      {
        path: '/workspace/improve-dashboard',
        head: 'abc123',
        branch: 'refs/heads/improve-dashboard',
        isBare: false,
        isMainWorktree: false
      }
    ])
    const existingPushTarget = {
      remoteName: 'pr-contributor-quirky',
      branchName: 'contributor/previous-fix',
      remoteUrl: 'https://github.com/contributor/quirky.git',
      remoteCreated: true
    }
    store.getAllWorktreeMeta.mockReturnValue({
      'repo-1::/workspace/previous-fix': makeWorktreeMeta({ pushTarget: existingPushTarget })
    })
    store.setWorktreeMeta.mockImplementation((_target: HostWorktreeTarget, meta) => meta)
    gitExecFileAsyncMock.mockImplementation(async (args: string[]) => {
      if (args[0] === 'remote' && args.length === 1) {
        return { stdout: 'pr-contributor-quirky\n', stderr: '' }
      }
      if (args[0] === 'remote' && args[1] === 'get-url') {
        return { stdout: 'https://github.com/contributor/quirky.git\n', stderr: '' }
      }
      return { stdout: '', stderr: '' }
    })

    await handlers['worktrees:create'](null, {
      repoId: 'repo-1',
      name: 'improve-dashboard',
      pushTarget: {
        remoteName: 'pr-contributor-quirky',
        branchName: 'contributor/new-fix',
        remoteUrl: 'https://github.com/contributor/quirky.git'
      }
    })

    expect(gitExecFileAsyncMock).not.toHaveBeenCalledWith(
      ['remote', 'add', expect.any(String), expect.any(String)],
      expect.any(Object)
    )
    expect(store.setWorktreeMeta).toHaveBeenCalledWith(
      hostWorktreeTarget({ id: 'repo-1::/workspace/improve-dashboard', hostId: 'local' }),
      expect.objectContaining({
        pushTarget: {
          remoteName: 'pr-contributor-quirky',
          branchName: 'contributor/new-fix',
          remoteUrl: 'https://github.com/contributor/quirky.git'
        }
      })
    )
  })

  it('threads explicit origin preference into dual-remote PR head resolution', async () => {
    store.getRepo.mockReturnValue({
      id: 'repo-1',
      path: '/workspace/repo',
      displayName: 'repo',
      badgeColor: '#000',
      addedAt: 0,
      issueSourcePreference: 'origin',
      worktreeBaseRef: null
    })
    getPullRequestPushTargetMock.mockResolvedValue({
      pushTarget: {
        remoteName: 'pr-prateek-quirky',
        branchName: 'prateek/fix-sidebar-agents-toggle',
        remoteUrl: 'git@github.com:prateek/quirky.git'
      }
    })
    gitExecFileAsyncMock.mockImplementation(async (args: string[]) => {
      if (args[0] === 'remote' && args[1] === 'get-url') {
        const url =
          args[2] === 'origin' ? ORIGIN_REMOTE_URL : 'git@github.com:org/upstream-repo.git'
        return { stdout: `${url}\n`, stderr: '' }
      }
      if (args[0] === 'remote') {
        return { stdout: 'origin\nupstream\n', stderr: '' }
      }
      if (args[0] === 'rev-parse') {
        return { stdout: 'abc123\n', stderr: '' }
      }
      return { stdout: '', stderr: '' }
    })

    const result = await resolvePrBase({
      repoId: 'repo-1',
      prNumber: 1738,
      headRefName: 'prateek/fix-sidebar-agents-toggle',
      isCrossRepository: true
    })

    expect(gitExecFileAsyncMock).toHaveBeenCalledWith(
      [
        'fetch',
        '--no-tags',
        'origin',
        `+refs/pull/1738/head:refs/quirky/pull/${ORIGIN_HEAD_COMPONENT}/1738`
      ],
      { cwd: '/workspace/repo', timeout: REVIEW_HEAD_FETCH_TIMEOUT_MS }
    )
    expect(gitExecFileAsyncMock).not.toHaveBeenCalledWith(
      ['remote', 'get-url', 'upstream'],
      expect.anything()
    )
    expect(getPullRequestPushTargetMock).toHaveBeenCalledWith(
      '/workspace/repo',
      1738,
      null,
      {},
      'origin'
    )
    expect(result).toMatchObject({
      baseBranch: 'abc123',
      headSha: 'abc123',
      branchNameOverride: 'prateek/fix-sidebar-agents-toggle',
      pushTarget: {
        remoteName: 'pr-prateek-quirky',
        branchName: 'prateek/fix-sidebar-agents-toggle',
        remoteUrl: 'git@github.com:prateek/quirky.git'
      }
    })
  })

  it('returns the same-repo PR head SHA and exact branch override when resolving a PR base', async () => {
    gitExecFileAsyncMock.mockImplementation(async (args: string[]) => {
      if (args[0] === 'rev-parse') {
        return { stdout: 'def456\n', stderr: '' }
      }
      return { stdout: '', stderr: '' }
    })

    const result = await resolvePrBase({
      repoId: 'repo-1',
      prNumber: 42,
      headRefName: 'feature/add-feature',
      isCrossRepository: false
    })

    expect(gitExecFileAsyncMock).toHaveBeenCalledWith(
      [
        'fetch',
        'origin',
        '+refs/heads/feature/add-feature:refs/remotes/origin/feature/add-feature'
      ],
      { cwd: '/workspace/repo' }
    )
    expect(gitExecFileAsyncMock).toHaveBeenCalledWith(
      ['rev-parse', '--verify', 'origin/feature/add-feature'],
      { cwd: '/workspace/repo' }
    )
    expect(result).toMatchObject({
      baseBranch: 'def456',
      headSha: 'def456',
      branchNameOverride: 'feature/add-feature',
      pushTarget: { remoteName: 'origin', branchName: 'feature/add-feature' }
    })
  })
})
