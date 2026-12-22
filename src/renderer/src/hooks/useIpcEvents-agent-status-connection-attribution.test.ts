import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createTestStore,
  makeTab,
  makeWorktree,
  TEST_REPO
} from '../store/slices/store-test-helpers'
import type { AppState } from '../store/types'
import { makePaneKey } from '../../../shared/stable-pane-id'
import { folderWorkspaceKey } from '../../../shared/workspace-scope'
import {
  buildStoreState,
  expectWorktreeRouting,
  FUTURE_LEAF_ID,
  FUTURE_PANE_KEY,
  futureTab,
  ORPHAN_LEAF_ID,
  ORPHAN_PANE_KEY,
  singleLeafLayout,
  STALE_PANE_KEY,
  statusEvent,
  TAB_1_LEAF_ID,
  TAB_1_PANE_KEY,
  type AgentStatusSetData,
  type StoreLike
} from './ipc-events-agent-status-store-test-fixtures'
import {
  mountAgentStatusBridge,
  mountIpcEvents
} from './ipc-events-agent-status-window-test-fixtures'

const LOCAL_WT1: StoreLike = {
  repos: [{ id: 'repo-1', connectionId: null }],
  worktreesByRepo: { 'repo-1': [{ id: 'wt-1', repoId: 'repo-1' }] }
}

const HYDRATED_FUTURE_TAB: StoreLike = {
  tabsByWorktree: futureTab('Copilot'),
  terminalLayoutsByTabId: singleLeafLayout('tab-future', FUTURE_LEAF_ID)
}

async function hydrateFromSnapshot(entry: AgentStatusSetData, store: StoreLike) {
  const setAgentStatus = vi.fn()
  await mountAgentStatusBridge(
    buildStoreState({ setAgentStatus, workspaceSessionReady: true, ...store }),
    { getSnapshot: () => Promise.resolve([entry]) }
  )
  await Promise.resolve()
  return setAgentStatus
}

describe('useIpcEvents agent status connection attribution', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.unstubAllGlobals()
  })

  it('preserves inactive, SSH, and folder routing parity in one batch', async () => {
    const folderId = 'folder-routing'
    const folderKey = folderWorkspaceKey(folderId)
    const routingCase = (
      index: number,
      tabId: string,
      ownerId: string,
      expected: boolean,
      extra: { payloadWorktreeId?: string; connectionId?: string; rootless?: boolean } = {}
    ) => {
      const leafId = `00000000-0000-4000-8002-00000000000${index + 1}`
      return {
        tabId,
        leafId,
        paneKey: makePaneKey(tabId, leafId),
        ownerId,
        expected,
        payloadWorktreeId: ownerId,
        ...extra
      }
    }
    const cases = [
      routingCase(0, 'tab-routing-inactive', 'wt-routing-local', true, { rootless: true }),
      routingCase(1, 'tab-routing-ssh-match', 'wt-routing-ssh', true, { connectionId: 'ssh-live' }),
      routingCase(2, 'tab-routing-ssh-mismatch', 'wt-routing-ssh', false, {
        connectionId: 'ssh-stale'
      }),
      routingCase(3, 'tab-routing-hydrating', 'wt-routing-hydrating', true, {
        connectionId: 'ssh-hydrating'
      }),
      routingCase(4, 'tab-routing-hydrating-mismatch', 'wt-routing-hydrating', false, {
        payloadWorktreeId: 'wt-routing-other',
        connectionId: 'ssh-hydrating'
      }),
      routingCase(5, 'tab-routing-folder', folderKey, true, { connectionId: 'ssh-folder-stale' })
    ]
    const tabsByWorktree: AppState['tabsByWorktree'] = {}
    const terminalLayoutsByTabId: AppState['terminalLayoutsByTabId'] = {}
    for (const entry of cases) {
      ;(tabsByWorktree[entry.ownerId] ??= []).push(
        makeTab({
          id: entry.tabId,
          worktreeId: entry.ownerId,
          title: 'Workspace',
          ptyId: `pty-${entry.tabId}`
        })
      )
      terminalLayoutsByTabId[entry.tabId] = {
        root: entry.rootless ? null : { type: 'leaf', leafId: entry.leafId },
        activeLeafId: entry.rootless ? null : entry.leafId,
        expandedLeafId: null
      }
    }
    const snapshot = cases.map((entry, index) =>
      statusEvent(1_700_000_001_000 + index, {
        paneKey: entry.paneKey,
        worktreeId: entry.payloadWorktreeId,
        ...(entry.connectionId ? { connectionId: entry.connectionId } : {}),
        prompt: `routing case ${index}`
      })
    )
    const localRepo = { ...TEST_REPO, id: 'repo-routing-local', connectionId: null }
    const sshRepo = { ...TEST_REPO, id: 'repo-routing-ssh', connectionId: 'ssh-live' }
    const store = createTestStore()
    store.setState({
      workspaceSessionReady: true,
      repos: [localRepo, sshRepo],
      worktreesByRepo: {
        [localRepo.id]: [makeWorktree({ id: 'wt-routing-local', repoId: localRepo.id })],
        [sshRepo.id]: [makeWorktree({ id: 'wt-routing-ssh', repoId: sshRepo.id })]
      },
      folderWorkspaces: [
        {
          id: folderId,
          projectGroupId: 'group-routing',
          name: 'Folder routing',
          folderPath: '/folder-routing',
          connectionId: 'ssh-folder-live',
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
      ],
      tabsByWorktree,
      terminalLayoutsByTabId,
      activeWorktreeId: null,
      settings: { ...store.getState().settings, terminalFontSize: 13 }
    } as Partial<AppState>)

    await mountIpcEvents(store, { getSnapshot: () => Promise.resolve(snapshot) })

    const applied = (paneKey: string): boolean =>
      store.getState().agentStatusByPaneKey[paneKey] !== undefined
    await vi.waitFor(() => {
      expect(cases.filter((entry) => entry.expected).every((entry) => applied(entry.paneKey))).toBe(
        true
      )
    })
    for (const entry of cases) {
      expect(applied(entry.paneKey)).toBe(entry.expected)
    }
  })

  it('pulls the snapshot once workspace session is ready even before settings load', async () => {
    const setAgentStatus = vi.fn()
    const getSnapshot = vi.fn(() => Promise.resolve([]))

    await mountAgentStatusBridge(
      buildStoreState({ setAgentStatus, workspaceSessionReady: true, settings: null }),
      { getSnapshot }
    )

    expect(getSnapshot).toHaveBeenCalledTimes(1)
    expect(setAgentStatus).not.toHaveBeenCalled()
  })

  it.each([
    {
      name: 'entries whose tabs are still unknown',
      entry: { paneKey: ORPHAN_PANE_KEY },
      store: {
        tabsByWorktree: {
          'wt-1': [{ id: 'tab-other', ptyId: 'pty-1', worktreeId: 'wt-1', title: 'Other' }]
        },
        terminalLayoutsByTabId: singleLeafLayout('tab-orphan', ORPHAN_LEAF_ID)
      }
    },
    {
      name: 'stale worktree-attributed entries for unknown panes',
      entry: { paneKey: ORPHAN_PANE_KEY, agentType: 'copilot', worktreeId: 'wt-1' },
      store: { ...LOCAL_WT1, ...HYDRATED_FUTURE_TAB }
    },
    {
      name: 'valid paneKeys whose leaf is not in the current layout',
      entry: { paneKey: STALE_PANE_KEY },
      store: HYDRATED_FUTURE_TAB
    }
  ])('silently discards snapshot $name', async ({ entry, store }) => {
    const setAgentStatus = await hydrateFromSnapshot(
      statusEvent(1_700_000_000_000, { state: 'done', ...entry }),
      store
    )

    expect(setAgentStatus).not.toHaveBeenCalled()
  })

  it('applies worktree-attributed child snapshots when runtime identity is present', async () => {
    const setAgentStatus = await hydrateFromSnapshot(
      {
        ...statusEvent(1_700_000_000_000, {
          paneKey: ORPHAN_PANE_KEY,
          prompt: 'child task',
          agentType: 'codex',
          worktreeId: 'wt-1',
          terminalHandle: 'term-child',
          orchestration: {
            taskId: 'task-child',
            dispatchId: 'dispatch-child',
            parentTerminalHandle: 'term-parent'
          }
        }),
        stateStartedAt: 1_699_999_999_000
      },
      { ...LOCAL_WT1, ...HYDRATED_FUTURE_TAB }
    )

    expect(setAgentStatus).toHaveBeenCalledTimes(1)
    expect(setAgentStatus).toHaveBeenCalledWith(
      ORPHAN_PANE_KEY,
      expect.objectContaining({
        state: 'working',
        prompt: 'child task',
        agentType: 'codex',
        orchestration: expect.objectContaining({ taskId: 'task-child' })
      }),
      undefined,
      { updatedAt: 1_700_000_000_000, stateStartedAt: 1_699_999_999_000 },
      expect.objectContaining({ worktreeId: 'wt-1', terminalHandle: 'term-child' }),
      undefined
    )
  })

  async function emitForTab1(connectionId: string | undefined, store: StoreLike) {
    const setAgentStatus = vi.fn()
    const bridge = await mountAgentStatusBridge(
      buildStoreState({
        setAgentStatus,
        workspaceSessionReady: true,
        tabsByWorktree: {
          'wt-1': [{ id: 'tab-1', ptyId: 'pty-1', worktreeId: 'wt-1', title: 'Terminal 1' }]
        },
        terminalLayoutsByTabId: singleLeafLayout('tab-1', TAB_1_LEAF_ID),
        ...store
      })
    )
    bridge.emit({
      paneKey: TAB_1_PANE_KEY,
      ...(connectionId ? { connectionId } : {}),
      state: 'working',
      receivedAt: 1_700_000_000_100,
      stateStartedAt: 1_699_999_999_100
    })
    return setAgentStatus
  }

  const REMOTE_WT1: StoreLike = {
    repos: [{ id: 'repo-1', connectionId: 'conn-1' }],
    worktreesByRepo: { 'repo-1': [{ id: 'wt-1', repoId: 'repo-1' }] }
  }

  it('forwards events whose connectionId matches the live repo connection', async () => {
    const setAgentStatus = await emitForTab1('conn-1', REMOTE_WT1)

    expect(setAgentStatus).toHaveBeenCalledWith(
      TAB_1_PANE_KEY,
      expect.objectContaining({ state: 'working' }),
      'Terminal 1',
      { updatedAt: 1_700_000_000_100, stateStartedAt: 1_699_999_999_100 },
      expectWorktreeRouting('wt-1'),
      undefined
    )
  })

  it('accepts events without a stamped connectionId for preload compatibility', async () => {
    const setAgentStatus = await emitForTab1(undefined, REMOTE_WT1)

    expect(setAgentStatus).toHaveBeenCalledTimes(1)
  })

  it.each([
    {
      name: 'events whose connectionId no longer matches the live local repo',
      connectionId: 'conn-stale',
      store: LOCAL_WT1
    },
    {
      name: 'remote-stamped events when the owning worktree is no longer in worktreesByRepo',
      connectionId: 'conn-other',
      store: { ...REMOTE_WT1, worktreesByRepo: { 'repo-1': [] } }
    }
  ])('drops $name', async ({ connectionId, store }) => {
    const setAgentStatus = await emitForTab1(connectionId, store)

    expect(setAgentStatus).not.toHaveBeenCalled()
  })

  it('keeps missing-tab runtime attribution for tabs that were never explicitly closed', async () => {
    const setAgentStatus = vi.fn()
    const bridge = await mountAgentStatusBridge(
      buildStoreState({
        setAgentStatus,
        workspaceSessionReady: true,
        settings: { terminalFontSize: 13, notifications: { enabled: false } },
        ...LOCAL_WT1,
        tabsByWorktree: { 'wt-1': [] }
      })
    )

    bridge.emit({
      ...statusEvent(1_700_000_000_200, {
        paneKey: FUTURE_PANE_KEY,
        prompt: 'runtime child',
        agentType: 'codex',
        worktreeId: 'wt-1',
        orchestration: { parentPaneKey: 'parent-tab:11111111-1111-4111-8111-111111111111' }
      }),
      stateStartedAt: 1_700_000_000_000
    })

    expect(setAgentStatus).toHaveBeenCalledTimes(1)
    expect(setAgentStatus).toHaveBeenCalledWith(
      FUTURE_PANE_KEY,
      expect.objectContaining({ state: 'working', prompt: 'runtime child', agentType: 'codex' }),
      undefined,
      { updatedAt: 1_700_000_000_200, stateStartedAt: 1_700_000_000_000 },
      expectWorktreeRouting('wt-1'),
      undefined
    )
  })
})
