// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { Workstream } from '../../../shared/fork-workstreams/workstream-types'
import type { RuntimeEnvironmentStatus } from '../../../shared/runtime-host-status'
import type { Tab, TabGroup } from '../../../shared/tab-types'

type MockAppState = {
  workstreamsById: Record<string, Workstream>
  runtimeStatusByEnvironmentId: Map<string, RuntimeEnvironmentStatus>
  unifiedTabsByWorktree: Record<string, readonly Tab[]>
  groupsByWorktree: Record<string, readonly TabGroup[]>
  activeGroupIdByWorktree: Record<string, string>
  activateTab: (tabId: string, opts?: { worktreeId?: string; recordFocus?: boolean }) => void
  focusGroup: (worktreeId: string, groupId: string) => void
}

type StoreHandle = {
  setState: (state: Partial<MockAppState>) => void
  getState: () => MockAppState
}

const mocks = vi.hoisted(
  (): {
    store?: StoreHandle
    activateTab: Mock<MockAppState['activateTab']>
    focusGroup: Mock<MockAppState['focusGroup']>
  } => ({
    activateTab: vi.fn(),
    focusGroup: vi.fn()
  })
)

vi.mock('@/store', async () => {
  const { create } = await import('zustand')
  const useAppStore = create<MockAppState>((set, get) => ({
    workstreamsById: {},
    runtimeStatusByEnvironmentId: new Map(),
    unifiedTabsByWorktree: {},
    groupsByWorktree: {},
    activeGroupIdByWorktree: {},
    activateTab: (tabId, opts) => {
      mocks.activateTab(tabId, opts)
      const worktreeId = opts?.worktreeId ?? ''
      const tab = (get().unifiedTabsByWorktree[worktreeId] ?? []).find((item) => item.id === tabId)
      set({
        groupsByWorktree: {
          [worktreeId]: (get().groupsByWorktree[worktreeId] ?? []).map((group) =>
            group.id === tab?.groupId ? { ...group, activeTabId: tabId } : group
          )
        },
        activeGroupIdByWorktree: { [worktreeId]: tab?.groupId ?? '' }
      })
    },
    focusGroup: (worktreeId, groupId) => {
      mocks.focusGroup(worktreeId, groupId)
      set({ activeGroupIdByWorktree: { [worktreeId]: groupId } })
    }
  }))
  mocks.store = useAppStore
  return { useAppStore }
})

import { useHiddenSessionTabGuard } from './use-hidden-session-tab-guard'

const WORKTREE_ID = 'wt-1'
const GROUP_ID = 'group-1'
const OTHER_GROUP_ID = 'group-2'
const ORCHESTRATOR_TAB = 'structured-agent-session-orch'
const LIAISON_TAB = 'structured-agent-session-liaison'
const FILE_TAB = 'file-tab'
const CHAT_TAB = 'structured-agent-session-mine'

function tab(
  id: string,
  contentType: Tab['contentType'],
  entityId: string,
  groupId = GROUP_ID
): Tab {
  return {
    id,
    entityId,
    groupId,
    worktreeId: WORKTREE_ID,
    contentType,
    label: id,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  }
}

function group(activeTabId: string | null, tabOrder: string[], id = GROUP_ID): TabGroup {
  return { id, worktreeId: WORKTREE_ID, activeTabId, tabOrder }
}

function workstream(): Workstream {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the selector reads only the home host and session ids of a workstream.
  return {
    id: 'ws_1',
    home: { hostId: 'local', workspaceKey: 'folder:ws', folderPath: '/ws' },
    orchestrator: { agentSessionId: 'orch' },
    liaison: { agentSessionId: 'liaison' }
  } as unknown as Workstream
}

function seed(args: {
  tabs: Tab[]
  groups: TabGroup[]
  focusedGroupId?: string
  withWorkstream?: boolean
}): void {
  mocks.store?.setState({
    workstreamsById: args.withWorkstream === false ? {} : { ws_1: workstream() },
    unifiedTabsByWorktree: { [WORKTREE_ID]: args.tabs },
    groupsByWorktree: { [WORKTREE_ID]: args.groups },
    activeGroupIdByWorktree: { [WORKTREE_ID]: args.focusedGroupId ?? GROUP_ID }
  })
}

function activeTabId(groupId = GROUP_ID): string | null | undefined {
  return mocks.store
    ?.getState()
    .groupsByWorktree[WORKTREE_ID]?.find((candidate) => candidate.id === groupId)?.activeTabId
}

describe('useHiddenSessionTabGuard', () => {
  beforeEach(() => {
    mocks.activateTab.mockClear()
    mocks.focusGroup.mockClear()
  })

  afterEach(cleanup)

  it('activates the next visible tab when the active tab is a hidden session', () => {
    seed({
      tabs: [
        tab(ORCHESTRATOR_TAB, 'agent-session', 'orch'),
        tab(FILE_TAB, 'editor', 'file-1'),
        tab(CHAT_TAB, 'agent-session', 'mine')
      ],
      groups: [group(ORCHESTRATOR_TAB, [ORCHESTRATOR_TAB, FILE_TAB, CHAT_TAB])]
    })

    renderHook(() => useHiddenSessionTabGuard({ groupId: GROUP_ID, worktreeId: WORKTREE_ID }))

    expect(mocks.activateTab).toHaveBeenCalledTimes(1)
    expect(mocks.activateTab).toHaveBeenCalledWith(FILE_TAB, {
      worktreeId: WORKTREE_ID,
      recordFocus: false
    })
    expect(activeTabId()).toBe(FILE_TAB)
  })

  it('does nothing when the active tab is visible', () => {
    seed({
      tabs: [tab(ORCHESTRATOR_TAB, 'agent-session', 'orch'), tab(FILE_TAB, 'editor', 'file-1')],
      groups: [group(FILE_TAB, [ORCHESTRATOR_TAB, FILE_TAB])]
    })

    renderHook(() => useHiddenSessionTabGuard({ groupId: GROUP_ID, worktreeId: WORKTREE_ID }))

    expect(mocks.activateTab).not.toHaveBeenCalled()
  })

  it('leaves the empty state alone when only hidden tabs remain', () => {
    seed({
      tabs: [
        tab(ORCHESTRATOR_TAB, 'agent-session', 'orch'),
        tab(LIAISON_TAB, 'agent-session', 'liaison')
      ],
      groups: [group(ORCHESTRATOR_TAB, [ORCHESTRATOR_TAB, LIAISON_TAB])]
    })

    renderHook(() => useHiddenSessionTabGuard({ groupId: GROUP_ID, worktreeId: WORKTREE_ID }))

    expect(mocks.activateTab).not.toHaveBeenCalled()
    expect(activeTabId()).toBe(ORCHESTRATOR_TAB)
  })

  it('hides nothing on a host without a workstream dashboard', () => {
    seed({
      tabs: [tab(ORCHESTRATOR_TAB, 'agent-session', 'orch'), tab(FILE_TAB, 'editor', 'file-1')],
      groups: [group(ORCHESTRATOR_TAB, [ORCHESTRATOR_TAB, FILE_TAB])],
      withWorkstream: false
    })

    renderHook(() => useHiddenSessionTabGuard({ groupId: GROUP_ID, worktreeId: WORKTREE_ID }))

    expect(mocks.activateTab).not.toHaveBeenCalled()
  })

  it('re-activates once when a hidden tab becomes active later, without looping', () => {
    seed({
      tabs: [tab(ORCHESTRATOR_TAB, 'agent-session', 'orch'), tab(FILE_TAB, 'editor', 'file-1')],
      groups: [group(FILE_TAB, [ORCHESTRATOR_TAB, FILE_TAB])]
    })
    renderHook(() => useHiddenSessionTabGuard({ groupId: GROUP_ID, worktreeId: WORKTREE_ID }))
    expect(mocks.activateTab).not.toHaveBeenCalled()

    act(() => {
      mocks.store?.setState({
        groupsByWorktree: { [WORKTREE_ID]: [group(ORCHESTRATOR_TAB, [ORCHESTRATOR_TAB, FILE_TAB])] }
      })
    })

    expect(mocks.activateTab).toHaveBeenCalledTimes(1)
    expect(activeTabId()).toBe(FILE_TAB)
  })

  it('does not move focus off the focused group when a background group is corrected', () => {
    seed({
      tabs: [
        tab(FILE_TAB, 'editor', 'file-1'),
        tab(ORCHESTRATOR_TAB, 'agent-session', 'orch', OTHER_GROUP_ID),
        tab(CHAT_TAB, 'agent-session', 'mine', OTHER_GROUP_ID)
      ],
      groups: [
        group(FILE_TAB, [FILE_TAB]),
        group(ORCHESTRATOR_TAB, [ORCHESTRATOR_TAB, CHAT_TAB], OTHER_GROUP_ID)
      ],
      focusedGroupId: GROUP_ID
    })

    renderHook(() => useHiddenSessionTabGuard({ groupId: OTHER_GROUP_ID, worktreeId: WORKTREE_ID }))

    expect(activeTabId(OTHER_GROUP_ID)).toBe(CHAT_TAB)
    expect(mocks.focusGroup).toHaveBeenCalledWith(WORKTREE_ID, GROUP_ID)
    expect(mocks.store?.getState().activeGroupIdByWorktree[WORKTREE_ID]).toBe(GROUP_ID)
  })
})
