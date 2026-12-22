import { describe, it, expect, vi, beforeEach } from 'vitest'
import './store-toast-and-agent-title-mocks-fixture'
import './store-pty-dispatcher-mock-fixture'
import { buildOrphanTerminalCleanupPatch } from './terminal-orphan-helpers'
import { createStoreCascadesMockApi } from './store-cascades-test-harness'
import { createTestStore, makeLayout, makeOpenFile } from './store-test-helpers'
import {
  WT1,
  browserRow,
  groupOf,
  seedWorktrees,
  terminalRows,
  viewOf
} from './store-workspace-scenario-fixture'
import type { AppState } from '../types'

const mockApi = createStoreCascadesMockApi()

const ORPHAN = 'orphan-terminal'
const EXISTING = 'existing-terminal'
const EDITOR_FILE = '/path/wt1/src/index.ts'

type Group = AppState['groupsByWorktree'][string][number]

function seedWorkspace(state: Partial<AppState> = {}) {
  const store = createTestStore()
  seedWorktrees(store, [WT1], state)
  return store
}

/** An orphan row (no view) beside `existing`, which is shown in `group-a`/`group-1`. */
function orphanBeside(existing: string[], groups: Group[], state: Partial<AppState> = {}) {
  return seedWorkspace({
    tabsByWorktree: { [WT1]: terminalRows(WT1, ORPHAN, ...existing) },
    unifiedTabsByWorktree: { [WT1]: existing.map((id) => viewOf(WT1, groups[0].id, id)) },
    groupsByWorktree: { [WT1]: groups },
    ptyIdsByTabId: Object.fromEntries([ORPHAN, ...existing].map((id) => [id, []])),
    ...state
  })
}

const orphanActive = {
  activeTabId: ORPHAN,
  activeTabIdByWorktree: { [WT1]: ORPHAN }
}

const createInactive = (store: ReturnType<typeof createTestStore>, groupId?: string) =>
  store.getState().createTab(WT1, groupId, undefined, { activate: false })

const groupIn = (store: ReturnType<typeof createTestStore>, groupId: string) =>
  store.getState().groupsByWorktree[WT1]?.find((group) => group.id === groupId)

const splitOf = (firstGroupId: string, secondGroupId: string) => ({
  [WT1]: {
    type: 'split' as const,
    direction: 'horizontal' as const,
    ratio: 0.5,
    first: { type: 'leaf' as const, groupId: firstGroupId },
    second: { type: 'leaf' as const, groupId: secondGroupId }
  }
})

const editorView = () => viewOf(WT1, 'group-editor', 'editor-view-1', EDITOR_FILE, 'editor')
const openEditorFile = () =>
  makeOpenFile({ id: EDITOR_FILE, worktreeId: WT1, filePath: EDITOR_FILE })

describe('setActiveWorktree', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockApi.worktrees.updateMeta.mockResolvedValue({})
  })

  it('publishes the first terminal and root tab group atomically', () => {
    const store = seedWorkspace({
      groupsByWorktree: {},
      activeGroupIdByWorktree: {},
      unifiedTabsByWorktree: {}
    })
    const snapshots: { terminalCount: number; unifiedCount: number; groupCount: number }[] = []
    const unsubscribe = store.subscribe((state) => {
      snapshots.push({
        terminalCount: state.tabsByWorktree[WT1]?.length ?? 0,
        unifiedCount: state.unifiedTabsByWorktree[WT1]?.length ?? 0,
        groupCount: state.groupsByWorktree[WT1]?.length ?? 0
      })
    })

    store.getState().createTab(WT1)
    unsubscribe()

    // Why: a terminal-only intermediate state mounts the legacy host and races the split-group host, duplicating setup panes and PTYs.
    expect(snapshots).toEqual([{ terminalCount: 1, unifiedCount: 1, groupCount: 1 }])
  })

  it('syncs the global active surface when focusing a different split group', () => {
    const store = seedWorkspace({
      activeWorktreeId: WT1,
      activeTabType: 'terminal',
      activeTabId: 'terminal-1',
      activeTabIdByWorktree: { [WT1]: 'terminal-1' },
      activeFileId: EDITOR_FILE,
      activeFileIdByWorktree: { [WT1]: EDITOR_FILE },
      activeTabTypeByWorktree: { [WT1]: 'terminal' },
      tabsByWorktree: { [WT1]: terminalRows(WT1, 'terminal-1') },
      openFiles: [openEditorFile()],
      unifiedTabsByWorktree: {
        [WT1]: [viewOf(WT1, 'group-terminal', 'terminal-1'), editorView()]
      },
      groupsByWorktree: {
        [WT1]: [
          groupOf(WT1, 'group-terminal', ['terminal-1']),
          groupOf(WT1, 'group-editor', ['editor-view-1'])
        ]
      },
      layoutByWorktree: splitOf('group-terminal', 'group-editor'),
      activeGroupIdByWorktree: { [WT1]: 'group-terminal' }
    })

    store.getState().focusGroup(WT1, 'group-editor')

    const s = store.getState()
    expect(s.activeGroupIdByWorktree[WT1]).toBe('group-editor')
    expect(s.activeTabType).toBe('editor')
    expect(s.activeTabTypeByWorktree[WT1]).toBe('editor')
    expect(s.activeFileId).toBe(EDITOR_FILE)
    expect(s.activeFileIdByWorktree[WT1]).toBe(EDITOR_FILE)
    expect(s.activeTabId).toBe('terminal-1')
  })

  it('promotes the next tab in the focused split into the global active surface on close', () => {
    const store = seedWorkspace({
      activeWorktreeId: WT1,
      activeTabType: 'browser',
      activeBrowserTabId: 'browser-1',
      activeBrowserTabIdByWorktree: { [WT1]: 'browser-1' },
      activeTabId: 'terminal-1',
      activeTabIdByWorktree: { [WT1]: 'terminal-1' },
      activeTabTypeByWorktree: { [WT1]: 'browser' },
      tabsByWorktree: { [WT1]: terminalRows(WT1, 'terminal-1') },
      browserTabsByWorktree: { [WT1]: [browserRow('browser-1', WT1)] },
      unifiedTabsByWorktree: {
        [WT1]: [
          viewOf(WT1, 'group-1', 'terminal-1'),
          viewOf(WT1, 'group-1', 'browser-view-1', 'browser-1', 'browser')
        ]
      },
      groupsByWorktree: {
        [WT1]: [groupOf(WT1, 'group-1', ['terminal-1', 'browser-view-1'], 'browser-view-1')]
      },
      layoutByWorktree: { [WT1]: { type: 'leaf', groupId: 'group-1' } },
      activeGroupIdByWorktree: { [WT1]: 'group-1' }
    })

    store.getState().closeBrowserTab('browser-1')

    const s = store.getState()
    expect(s.groupsByWorktree[WT1]?.[0]?.activeTabId).toBe('terminal-1')
    expect(s.activeTabType).toBe('terminal')
    expect(s.activeTabTypeByWorktree[WT1]).toBe('terminal')
    expect(s.activeTabId).toBe('terminal-1')
    expect(s.activeBrowserTabId).toBeNull()
    expect(s.activeBrowserTabIdByWorktree[WT1]).toBeNull()
  })

  it('promotes the sibling group into the global active surface when closing a focused empty split', () => {
    const store = seedWorkspace({
      activeWorktreeId: WT1,
      activeTabType: 'terminal',
      activeTabTypeByWorktree: { [WT1]: 'terminal' },
      activeFileId: EDITOR_FILE,
      activeFileIdByWorktree: { [WT1]: EDITOR_FILE },
      openFiles: [openEditorFile()],
      unifiedTabsByWorktree: { [WT1]: [editorView()] },
      // Deliberately crossed: the empty group lists the view and the editor group lists none.
      groupsByWorktree: {
        [WT1]: [
          groupOf(WT1, 'group-empty', ['editor-view-1'], null),
          groupOf(WT1, 'group-editor', [], 'editor-view-1')
        ]
      },
      layoutByWorktree: splitOf('group-empty', 'group-editor'),
      activeGroupIdByWorktree: { [WT1]: 'group-empty' }
    })

    expect(store.getState().closeEmptyGroup(WT1, 'group-editor')).toBe(false)
    store.getState().closeEmptyGroup(WT1, 'group-empty')

    const s = store.getState()
    expect(s.groupsByWorktree[WT1]?.map((group) => group.id)).toEqual(['group-editor'])
    expect(s.activeGroupIdByWorktree[WT1]).toBe('group-editor')
    expect(s.activeTabType).toBe('editor')
    expect(s.activeTabTypeByWorktree[WT1]).toBe('editor')
    expect(s.activeFileId).toBe(EDITOR_FILE)
    expect(s.activeFileIdByWorktree[WT1]).toBe(EDITOR_FILE)
  })

  it('reuses the lowest available terminal number after closes', () => {
    const store = seedWorkspace()

    const first = store.getState().createTab(WT1)
    const second = store.getState().createTab(WT1)
    expect(first.title).toBe('Terminal 1')
    expect(second.title).toBe('Terminal 2')

    store.getState().closeTab(first.id)
    store.getState().closeTab(second.id)

    expect(store.getState().createTab(WT1).title).toBe('Terminal 1')
  })

  it('preserves cleanup-owned references when there are no orphan terminals', () => {
    const store = seedWorkspace({
      tabsByWorktree: { [WT1]: terminalRows(WT1, 'terminal-1') },
      unifiedTabsByWorktree: { [WT1]: [viewOf(WT1, 'group-1', 'terminal-1')] },
      ptyIdsByTabId: { 'terminal-1': [] },
      activeTabId: 'terminal-1',
      activeTabIdByWorktree: { [WT1]: 'terminal-1' }
    })

    const state = store.getState()
    const patch = buildOrphanTerminalCleanupPatch(state, WT1, new Set())

    for (const key of [
      'tabsByWorktree',
      'ptyIdsByTabId',
      'runtimePaneTitlesByTabId',
      'expandedPaneByTabId',
      'canExpandPaneByTabId',
      'terminalLayoutsByTabId',
      'pendingStartupByTabId',
      'pendingInitialCwdByTabId',
      'pendingIssueCommandSplitByTabId',
      'automaticAgentResumeClaimsByTabId',
      'tabBarOrderByWorktree',
      'cacheTimerByKey',
      'activeTabIdByWorktree'
    ] as const) {
      expect(patch[key]).toBe(state[key])
    }
    expect(patch.activeTabId).toBe(state.activeTabId)
  })

  it('removes orphan terminal caches while creating a replacement tab', () => {
    const store = seedWorkspace({
      tabsByWorktree: { [WT1]: terminalRows(WT1, ORPHAN) },
      unifiedTabsByWorktree: { [WT1]: [] },
      ptyIdsByTabId: { [ORPHAN]: [] },
      runtimePaneTitlesByTabId: { [ORPHAN]: { 1: 'stale' } },
      terminalLayoutsByTabId: { [ORPHAN]: makeLayout() },
      pendingStartupByTabId: { [ORPHAN]: { command: 'codex' } },
      automaticAgentResumeClaimsByTabId: {
        [ORPHAN]: {
          worktreeId: WT1,
          launchAgent: 'codex',
          providerSession: { key: 'session_id', id: 'sess-1' }
        }
      },
      pendingInitialCwdByTabId: { [ORPHAN]: '/repo/packages/web' },
      tabBarOrderByWorktree: { [WT1]: [ORPHAN] },
      cacheTimerByKey: { [`${ORPHAN}:seed`]: 123 },
      ...orphanActive
    })

    const replacement = store.getState().createTab(WT1)
    const s = store.getState()

    expect(s.tabsByWorktree[WT1]?.map((tab) => tab.id)).toEqual([replacement.id])
    for (const map of [
      s.ptyIdsByTabId,
      s.runtimePaneTitlesByTabId,
      s.terminalLayoutsByTabId,
      s.pendingStartupByTabId,
      s.automaticAgentResumeClaimsByTabId,
      s.pendingInitialCwdByTabId
    ]) {
      expect(map[ORPHAN]).toBeUndefined()
    }
    expect(s.cacheTimerByKey[`${ORPHAN}:seed`]).toBeUndefined()
    const replacementLayout = s.terminalLayoutsByTabId[replacement.id]
    expect(replacementLayout?.root).toEqual({
      type: 'leaf',
      leafId: replacementLayout?.activeLeafId
    })
  })

  it('clears orphan active terminal state while creating an inactive replacement tab', () => {
    const store = orphanBeside([], [groupOf(WT1, 'group-1', [ORPHAN])], orphanActive)

    const replacement = createInactive(store)
    const s = store.getState()

    expect(s.tabsByWorktree[WT1]?.map((tab) => tab.id)).toEqual([replacement.id])
    expect(s.activeTabId).toBeNull()
    expect(s.activeTabIdByWorktree[WT1]).toBe(replacement.id)
    expect(s.groupsByWorktree[WT1]?.[0]?.activeTabId).toBe(replacement.id)
    expect(s.groupsByWorktree[WT1]?.[0]?.tabOrder).toEqual([replacement.id])
  })

  it('uses cleanup active fallback when inactive creation removes an orphan active tab', () => {
    const groups = [groupOf(WT1, 'group-a', [EXISTING]), groupOf(WT1, 'group-b', [])]
    const store = orphanBeside([EXISTING], groups, orphanActive)

    const created = createInactive(store, 'group-b')
    const s = store.getState()

    expect(s.activeTabId).toBeNull()
    expect(s.activeTabIdByWorktree[WT1]).toBe(EXISTING)
    expect(s.tabsByWorktree[WT1]?.map((tab) => tab.id)).toEqual([EXISTING, created.id])
    expect(groupIn(store, 'group-b')).toMatchObject({
      activeTabId: created.id,
      tabOrder: [created.id]
    })
  })

  it('keeps surviving target-group tab active when inactive creation removes an orphan', () => {
    const group = { ...groupOf(WT1, 'group-1', [ORPHAN, EXISTING]), recentTabIds: [ORPHAN] }
    const store = orphanBeside([EXISTING], [group], orphanActive)

    const created = createInactive(store, 'group-1')

    expect(store.getState().activeTabIdByWorktree[WT1]).toBe(EXISTING)
    expect(groupIn(store, 'group-1')).toMatchObject({
      activeTabId: EXISTING,
      tabOrder: [EXISTING, created.id],
      recentTabIds: [EXISTING]
    })
  })

  it('keeps inactive terminal creation active state scoped to the target group', () => {
    const store = seedWorkspace({
      tabsByWorktree: { [WT1]: terminalRows(WT1, EXISTING) },
      unifiedTabsByWorktree: { [WT1]: [viewOf(WT1, 'group-a', EXISTING)] },
      groupsByWorktree: {
        [WT1]: [groupOf(WT1, 'group-a', [EXISTING]), groupOf(WT1, 'group-b', [])]
      },
      ptyIdsByTabId: { [EXISTING]: [] },
      activeTabId: EXISTING,
      activeTabIdByWorktree: { [WT1]: EXISTING }
    })

    const created = createInactive(store, 'group-b')

    expect(store.getState().activeTabIdByWorktree[WT1]).toBe(EXISTING)
    expect(groupIn(store, 'group-a')?.activeTabId).toBe(EXISTING)
    expect(groupIn(store, 'group-b')?.activeTabId).toBe(created.id)
    expect(groupIn(store, 'group-b')?.tabOrder).toEqual([created.id])
  })

  it('clears orphan terminal state from non-target groups during tab creation', () => {
    const store = orphanBeside(
      [],
      [
        { ...groupOf(WT1, 'group-a', [ORPHAN]), recentTabIds: [ORPHAN] },
        groupOf(WT1, 'group-b', [])
      ]
    )

    const created = createInactive(store, 'group-b')

    expect(groupIn(store, 'group-a')).toMatchObject({
      activeTabId: null,
      tabOrder: [],
      recentTabIds: []
    })
    expect(groupIn(store, 'group-b')).toMatchObject({
      activeTabId: created.id,
      tabOrder: [created.id]
    })
  })

  it('keeps surviving non-target group tab active when inactive creation removes an orphan', () => {
    const store = orphanBeside(
      [EXISTING],
      [
        { ...groupOf(WT1, 'group-a', [ORPHAN, EXISTING]), recentTabIds: [ORPHAN] },
        groupOf(WT1, 'group-b', [])
      ]
    )

    const created = createInactive(store, 'group-b')

    expect(groupIn(store, 'group-a')).toMatchObject({
      activeTabId: EXISTING,
      tabOrder: [EXISTING],
      recentTabIds: [EXISTING]
    })
    expect(groupIn(store, 'group-b')).toMatchObject({
      activeTabId: created.id,
      tabOrder: [created.id]
    })
  })
})
