import { describe, it, expect, vi, beforeEach } from 'vitest'
import './store-toast-and-agent-title-mocks-fixture'
import './store-pty-dispatcher-mock-fixture'
import { toast } from 'sonner'
import { createStoreCascadesMockApi } from './store-cascades-test-harness'
import { getDefaultSettings } from '../../../../shared/constants'
import { createCompatibleRuntimeStatusResponseIfNeeded } from '../../runtime/runtime-compatibility-test-fixture'
import { clearRuntimeCompatibilityCacheForTests } from '../../runtime/runtime-rpc-client'
import {
  loadSessionCommitDrafts,
  saveSessionCommitDrafts
} from '@/lib/source-control-commit-draft-session'
import {
  loadSessionPullRequestDraft,
  saveSessionPullRequestDraftFields
} from '@/lib/pull-request-draft-session'
import { getWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import type { AppState } from '../types'
import { createTestStore, makeLayout, makeOpenFile, seedStore } from './store-test-helpers'
import {
  WT1,
  WT2,
  seedWorktrees,
  terminalRows,
  worktreeAt
} from './store-workspace-scenario-fixture'
import { answerRuntimeRpc, rpcOk } from './store-sleep-fixture'

const mockApi = createStoreCascadesMockApi()

const remove = (store: ReturnType<typeof createTestStore>, id: string, force?: boolean) =>
  store.getState().removeWorktree({ id, executionHostId: null }, force)

function seedWithTerminal(id: string, state: Partial<AppState> = {}) {
  const store = createTestStore()
  seedWorktrees(store, [id], {
    tabsByWorktree: { [id]: terminalRows(id, 'tab1') },
    ptyIdsByTabId: { tab1: ['pty1'] },
    terminalLayoutsByTabId: { tab1: makeLayout() },
    ...state
  })
  return store
}

function searchState(query: string, collapsed: string[]) {
  return {
    query,
    caseSensitive: true,
    wholeWord: false,
    useRegex: false,
    includePattern: '*.ts',
    excludePattern: '',
    results: { files: [], totalMatches: 0, truncated: false },
    resultOwner: null,
    loading: false,
    collapsedFiles: new Set(collapsed)
  }
}

type DeleteRow = AppState['deleteStateByWorktreeId'][string]

const deleteRow = (overrides: Partial<DeleteRow>): DeleteRow => ({
  isDeleting: false,
  error: null,
  canForceDelete: false,
  forceDeleteReason: null,
  ...overrides
})

const inFlight = (phase: 'queued' | 'deleting') => deleteRow({ isDeleting: true, phase })
const failedDirty = deleteRow({
  error: 'old failure',
  canForceDelete: true,
  forceDeleteReason: 'dirty'
})

const marked = (phase: 'queued' | 'deleting') => ({
  isDeleting: true,
  phase,
  error: null,
  canForceDelete: false
})

const FEATURE = 'repo1::/workspace/feature-wt'
const IPC = "Error invoking remote method 'worktrees:remove': Error: "
const NESTED =
  'Refusing to delete worktree because it contains another registered worktree: /path/wt1/child'
const LOCKED =
  "fatal: cannot remove a locked working tree, lock reason: claude session\nuse 'remove -f -f' to override or unlock first"
const RAW_DIRTY =
  "fatal: '/workspace/feature-wt' contains modified or untracked files, use --force to delete it"
const GONE = 'Worktree is no longer registered with Git and its directory is already gone.'
const ORPHANED = 'Worktree is no longer registered with Git but its directory remains.'
const DIRTY_PREFLIGHT = 'Failed to delete worktree at /workspace/feature-wt. ?? scratch.txt'

describe('removeWorktree cascade', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    clearRuntimeCompatibilityCacheForTests()
    saveSessionCommitDrafts({})
    mockApi.worktrees.remove.mockResolvedValue(undefined)
    mockApi.worktrees.forceDeletePreservedBranch.mockResolvedValue({ deleted: true })
    mockApi.runtimeEnvironments.call.mockReset()
    answerRuntimeRpc(mockApi, () => undefined)
  })

  it('cleans up all associated state on successful removal', async () => {
    const file = '/path/wt1/file.ts'
    const store = seedWithTerminal(WT1, {
      tabsByWorktree: { [WT1]: terminalRows(WT1, 'tab1', 'tab2') },
      ptyIdsByTabId: { tab1: ['pty1'], tab2: ['pty2'] },
      terminalLayoutsByTabId: { tab1: makeLayout(), tab2: makeLayout() },
      deleteStateByWorktreeId: { [WT1]: deleteRow({}) },
      fileSearchStateByWorktree: { [WT1]: searchState('needle', [file]) },
      activeWorktreeId: WT1,
      activeTabId: 'tab1',
      openFiles: [makeOpenFile({ id: file, worktreeId: WT1 })],
      activeFileId: file,
      activeTabType: 'editor',
      activeFileIdByWorktree: { [WT1]: file },
      activeTabTypeByWorktree: { [WT1]: 'editor' },
      rightSidebarExplorerViewByWorktree: { [WT1]: 'search' }
    })
    saveSessionCommitDrafts({ [WT1]: 'feat: stale draft', [WT2]: 'fix: keep draft' })
    const revisions = { base: 0, title: 1, body: 0, draft: 0 }
    saveSessionPullRequestDraftFields('pr-1', WT1, { title: 'Stale draft' }, revisions)
    saveSessionPullRequestDraftFields('pr-2', WT2, { title: 'Keep draft' }, revisions)

    const result = await remove(store, WT1)
    const s = store.getState()

    expect(result).toEqual({ ok: true })
    expect(s.worktreesByRepo['repo1']).toEqual([])
    expect(s.tabsByWorktree[WT1]).toBeUndefined()
    for (const tabId of ['tab1', 'tab2']) {
      expect(s.ptyIdsByTabId[tabId]).toBeUndefined()
      expect(s.terminalLayoutsByTabId[tabId]).toBeUndefined()
    }
    expect(s.deleteStateByWorktreeId[WT1]).toBeUndefined()
    expect(s.fileSearchStateByWorktree[WT1]).toBeUndefined()
    expect(s.activeWorktreeId).toBeNull()
    expect(s.activeTabId).toBeNull()
    expect(s.openFiles).toEqual([])
    expect(s.activeFileId).toBeNull()
    expect(s.activeTabType).toBe('terminal')
    expect(s.activeFileIdByWorktree[WT1]).toBeUndefined()
    expect(s.activeTabTypeByWorktree[WT1]).toBeUndefined()
    expect(s.rightSidebarExplorerViewByWorktree[WT1]).toBeUndefined()
    expect(loadSessionCommitDrafts()).toEqual({ [WT2]: 'fix: keep draft' })
    expect(loadSessionPullRequestDraft('pr-1')).toBeUndefined()
    expect(loadSessionPullRequestDraft('pr-2')?.fields).toEqual({ title: 'Keep draft' })
  })

  it.each([
    ['warns when workspace removal keeps the local branch', false],
    ['can suppress preserved branch warning toasts for batched cleanup removal', true]
  ])('%s', async (_title, suppress) => {
    mockApi.worktrees.remove.mockResolvedValueOnce({
      preservedBranch: { branchName: 'feature/test', head: 'def456' }
    })
    const store = createTestStore()
    seedStore(store, {
      worktreesByRepo: { repo1: [worktreeAt(WT1, { displayName: 'Review cleanup' })] }
    })

    const result = await store
      .getState()
      .removeWorktree(
        { id: WT1, executionHostId: null },
        false,
        suppress ? { suppressPreservedBranchToast: true } : undefined
      )

    expect(result).toEqual({
      ok: true,
      preservedBranch: { branchName: 'feature/test', head: 'def456', hostId: 'local' }
    })
    if (suppress) {
      expect(toast.warning).not.toHaveBeenCalled()
    } else {
      expect(toast.warning).toHaveBeenCalledWith('Worktree deleted, branch kept', {
        id: 'preserved-branch:feature/test:def456',
        description: expect.anything(),
        dismissible: true,
        duration: Infinity
      })
    }
  })

  it('sets delete state with dirty/untracked error and canForceDelete=true on failure', async () => {
    const error = 'Worktree has uncommitted or untracked changes.'
    mockApi.worktrees.remove.mockRejectedValueOnce(new Error(error))
    const store = seedWithTerminal(WT1, { activeWorktreeId: WT1, activeTabId: 'tab1' })

    const result = await remove(store, WT1)
    const s = store.getState()

    expect(result).toEqual({ ok: false, error })
    expect(s.deleteStateByWorktreeId[WT1]).toEqual(
      deleteRow({ error, canForceDelete: true, forceDeleteReason: 'dirty' })
    )
    expect(s.worktreesByRepo['repo1']).toHaveLength(1)
    expect(s.tabsByWorktree[WT1]).toHaveLength(1)
    expect(s.ptyIdsByTabId['tab1']).toEqual(['pty1'])
    expect(mockApi.pty.kill).not.toHaveBeenCalled()
    expect(s.activeWorktreeId).toBe(WT1)
  })

  it.each([
    ['deleting', 'markWorktreesDeleting'],
    ['queued', 'markWorktreesQueuedForDeletion']
  ] as const)('marks multiple worktrees %s in one optimistic state update', (phase, action) => {
    const store = createTestStore()
    seedStore(store, { deleteStateByWorktreeId: { [WT1]: failedDirty } })

    store.getState()[action]([WT1, WT2, WT1])

    expect(store.getState().deleteStateByWorktreeId).toMatchObject({
      [WT1]: marked(phase),
      [WT2]: marked(phase)
    })
  })

  it('tracks and clears same-id deletion state independently by host', () => {
    const store = createTestStore()
    const local = { id: 'repo1::/path/shared', hostId: 'local' as const }
    const remote = { id: local.id, hostId: 'ssh:box' as const }
    const rowOf = (target: typeof local | typeof remote) =>
      store.getState().deleteStateByWorktreeId[getWorktreeHostIdentity(target)]

    store.getState().markWorktreesDeleting([local, remote])

    expect(rowOf(local)).toMatchObject({ isDeleting: true, executionHostId: 'local' })
    expect(rowOf(remote)).toMatchObject({ isDeleting: true, executionHostId: 'ssh:box' })

    store.getState().clearWorktreeDeleteState(local.id, local.hostId)

    expect(rowOf(local)).toBeUndefined()
    expect(rowOf(remote)).toMatchObject({ isDeleting: true, executionHostId: 'ssh:box' })
  })

  it('promotes a queued row to deleting when a real delete starts (phase-aware skip guard)', () => {
    const store = createTestStore()
    seedStore(store, {
      deleteStateByWorktreeId: { [WT1]: inFlight('queued'), [WT2]: inFlight('deleting') }
    })

    store.getState().markWorktreesDeleting([WT1, WT2])

    expect(store.getState().deleteStateByWorktreeId).toMatchObject({
      [WT1]: marked('deleting'),
      [WT2]: marked('deleting')
    })
  })

  it('keeps active deletion state when cleanup queues stale rows', () => {
    const store = createTestStore()
    seedStore(store, { deleteStateByWorktreeId: { [WT1]: inFlight('deleting') } })

    store.getState().markWorktreesQueuedForDeletion([WT1, WT2])

    expect(store.getState().deleteStateByWorktreeId).toMatchObject({
      [WT1]: marked('deleting'),
      [WT2]: marked('queued')
    })
  })

  // Why a table (#19334): these differ only in the raised message and the classification it earns;
  // the IPC wrapper is stripped for display while classification still reads the wrapped input.
  it.each([
    [
      'offers force delete for Electron-wrapped local dirty preflight errors',
      IPC + DIRTY_PREFLIGHT,
      DIRTY_PREFLIGHT,
      { canForceDelete: true, forceDeleteReason: 'dirty' }
    ],
    [
      'offers force delete when Git already removed an unregistered worktree',
      IPC + GONE,
      GONE,
      { canForceDelete: true, forceDeleteReason: 'missing-registration' }
    ],
    [
      'does not offer force delete when Electron wraps SSH filesystem provider failures',
      `${IPC}SSH filesystem provider unavailable`,
      'SSH filesystem provider unavailable',
      { canForceDelete: false, forceDeleteReason: null }
    ],
    [
      'offers force delete for SSH raw Git dirty removal errors',
      RAW_DIRTY,
      RAW_DIRTY,
      { canForceDelete: true, forceDeleteReason: 'dirty' }
    ],
    [
      'does not offer force delete for locked worktree removal errors',
      LOCKED,
      LOCKED,
      { canForceDelete: false, forceDeleteReason: null, lockReason: null }
    ],
    [
      'does not offer force delete for protected worktree removal failures',
      NESTED,
      NESTED,
      { canForceDelete: false, forceDeleteReason: null }
    ],
    [
      'does not offer force delete when Electron wraps protected removal failures',
      IPC + NESTED,
      NESTED,
      { canForceDelete: false, forceDeleteReason: null }
    ],
    [
      'offers force delete for orphaned Quirky worktree directories',
      IPC + ORPHANED,
      ORPHANED,
      { canForceDelete: true, forceDeleteReason: 'orphan-directory' }
    ]
  ])('%s', async (_title, raised, displayed, classification) => {
    mockApi.worktrees.remove.mockRejectedValueOnce(new Error(raised))
    const store = createTestStore()
    seedWorktrees(store, [FEATURE])

    const result = await remove(store, FEATURE)

    expect(result).toEqual({ ok: false, error: displayed })
    expect(store.getState().deleteStateByWorktreeId[FEATURE]).toEqual({
      isDeleting: false,
      error: displayed,
      ...classification
    })
  })

  it('sets canForceDelete=false when force=true removal fails', async () => {
    mockApi.worktrees.remove.mockRejectedValueOnce(new Error('fatal error'))
    const store = createTestStore()
    seedWorktrees(store, [WT1])

    const result = await remove(store, WT1, true)

    expect(result).toEqual({ ok: false, error: 'fatal error' })
    expect(store.getState().deleteStateByWorktreeId[WT1]).toEqual(
      deleteRow({ error: 'fatal error' })
    )
  })

  it.each([
    'Could not connect to the remote Quirky runtime.',
    'Remote Quirky runtime closed the connection.',
    'Timed out waiting for the remote Quirky runtime to respond.'
  ])(
    'does not offer force delete for wrapped remote runtime failure: %s',
    async (runtimeFailure) => {
      const wrapped = `Error invoking remote method 'runtime-environments:call': Error: ${runtimeFailure}`
      mockApi.runtimeEnvironments.call.mockImplementation(async (args: { method: string }) => {
        const compatibility = createCompatibleRuntimeStatusResponseIfNeeded(args)
        if (compatibility) {
          return compatibility
        }
        if (args.method === 'repo.hooksCheck') {
          return rpcOk({ hasHooks: false, hooks: null, mayNeedUpdate: false })
        }
        throw new Error(wrapped)
      })
      const store = createTestStore()
      seedStore(store, {
        settings: { ...getDefaultSettings('/tmp'), activeRuntimeEnvironmentId: 'env-1' },
        worktreesByRepo: { repo1: [worktreeAt(WT1, { hostId: 'runtime:env-1' })] }
      })

      const result = await remove(store, WT1)

      // The wrapper is stripped for display; the runtime failure text is what the user sees.
      expect(result).toEqual({ ok: false, error: runtimeFailure })
      expect(store.getState().deleteStateByWorktreeId[WT1]).toEqual(
        deleteRow({ error: runtimeFailure })
      )
      expect(mockApi.worktrees.remove).not.toHaveBeenCalled()
    }
  )

  it('does NOT affect other worktrees', async () => {
    const store = createTestStore()
    const kept = { ...searchState('keep', ['/path/wt2/notes.md']), includePattern: '*.md' }
    seedWorktrees(store, [WT1, WT2], {
      tabsByWorktree: { [WT1]: terminalRows(WT1, 'tab1'), [WT2]: terminalRows(WT2, 'tab2') },
      ptyIdsByTabId: { tab1: ['pty1'], tab2: ['pty2'] },
      terminalLayoutsByTabId: { tab1: makeLayout(), tab2: makeLayout() },
      fileSearchStateByWorktree: { [WT1]: searchState('old', []), [WT2]: kept },
      activeWorktreeId: WT2,
      activeTabId: 'tab2'
    })

    await remove(store, WT1)
    const s = store.getState()

    expect(s.tabsByWorktree[WT2]).toHaveLength(1)
    expect(s.tabsByWorktree[WT2][0].id).toBe('tab2')
    expect(s.ptyIdsByTabId['tab2']).toEqual(['pty2'])
    expect(s.terminalLayoutsByTabId['tab2']).toEqual(makeLayout())
    expect(s.fileSearchStateByWorktree[WT2]?.query).toBe('keep')
    expect(s.activeWorktreeId).toBe(WT2)
    expect(s.activeTabId).toBe('tab2')

    expect(s.worktreesByRepo['repo1'].find((w) => w.id === WT1)).toBeUndefined()
    expect(s.tabsByWorktree[WT1]).toBeUndefined()
    expect(s.ptyIdsByTabId['tab1']).toBeUndefined()
    expect(s.terminalLayoutsByTabId['tab1']).toBeUndefined()
    expect(s.fileSearchStateByWorktree[WT1]).toBeUndefined()
  })

  it('shuts down terminals after the backend confirms worktree removal', async () => {
    const callOrder: string[] = []
    mockApi.pty.kill.mockImplementationOnce(async () => {
      callOrder.push('kill')
    })
    mockApi.worktrees.remove.mockImplementationOnce(async () => {
      callOrder.push('remove')
    })
    const store = seedWithTerminal(WT1)

    const result = await remove(store, WT1)

    expect(result).toEqual({ ok: true })
    expect(callOrder).toEqual(['remove', 'kill'])
  })
})
