import { describe, expect, it, vi } from 'vitest'
import type { Workstream } from '../../../shared/fork-workstreams/workstream-types'
import type { Tab } from '../../../shared/tab-types'
import {
  sweepSupersededOrchestratorTabs,
  type OrchestratorTabsState
} from './workstream-orchestrator-tabs'

const HOME = 'folder:ws_a-home'

function makeWorkstream(agentSessionId: string | null): Workstream {
  return {
    id: 'ws_a',
    schemaVersion: 1,
    name: 'ws_a',
    slug: 'ws_a',
    ownerHostId: 'local',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    archivedAt: null,
    tracker: null,
    branchBase: 'you/branch',
    settings: { workerCap: 4, defaultWorkerAgent: null },
    home: { hostId: 'local', workspaceKey: HOME, folderPath: '/ws/ws_a' },
    orchestrator: {
      agent: 'claude',
      model: null,
      agentSessionId,
      providerSessionId: null,
      state: 'running',
      restarts: []
    },
    runId: 'run-ws_a',
    members: [],
    todos: [],
    activity: []
  }
}

function chatTab(entityId: string, overrides: Partial<Tab> = {}): Tab {
  return {
    id: `agent-session:${entityId}`,
    entityId,
    groupId: 'group-1',
    worktreeId: HOME,
    contentType: 'agent-session',
    agentSessionAgent: 'claude',
    label: 'ws_a',
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 1,
    ...overrides
  }
}

function makeState(
  tabs: Tab[],
  { activeTabId = null }: { activeTabId?: string | null } = {}
): OrchestratorTabsState & {
  closeUnifiedTab: ReturnType<typeof vi.fn>
  activateTab: ReturnType<typeof vi.fn<OrchestratorTabsState['activateTab']>>
  focusGroup: ReturnType<typeof vi.fn<OrchestratorTabsState['focusGroup']>>
} {
  return {
    unifiedTabsByWorktree: { [HOME]: tabs },
    groupsByWorktree: {
      [HOME]: [
        { id: 'group-1', worktreeId: HOME, activeTabId, tabOrder: tabs.map((tab) => tab.id) }
      ]
    },
    activeGroupIdByWorktree: { [HOME]: 'group-1' },
    closeUnifiedTab: vi.fn(() => null),
    activateTab: vi.fn<OrchestratorTabsState['activateTab']>(),
    focusGroup: vi.fn<OrchestratorTabsState['focusGroup']>()
  }
}

function makeTwoGroupState(focusedGroupId: string, activeByGroup: Record<string, string>) {
  const tabs = [chatTab('old', { groupId: 'group-1' }), chatTab('new', { groupId: 'group-2' })]
  const state = makeState(tabs)
  state.groupsByWorktree = {
    [HOME]: [
      {
        id: 'group-1',
        worktreeId: HOME,
        activeTabId: activeByGroup['group-1'],
        tabOrder: ['agent-session:old']
      },
      {
        id: 'group-2',
        worktreeId: HOME,
        activeTabId: activeByGroup['group-2'],
        tabOrder: ['agent-session:new']
      }
    ]
  }
  state.activeGroupIdByWorktree = { [HOME]: focusedGroupId }
  return state
}

const CLOSE_OPTS = { preserveWorktreeSelection: true }

describe('sweepSupersededOrchestratorTabs', () => {
  it('closes the unfocused chat tab of a replaced session', () => {
    const state = makeState([chatTab('old'), chatTab('new')], { activeTabId: 'agent-session:new' })

    sweepSupersededOrchestratorTabs(() => state, makeWorkstream('new'), new Set(['old']))

    expect(state.closeUnifiedTab).toHaveBeenCalledTimes(1)
    expect(state.closeUnifiedTab).toHaveBeenCalledWith('agent-session:old', CLOSE_OPTS)
    expect(state.activateTab).not.toHaveBeenCalled()
  })

  it('moves focus to the new session tab before closing the focused replaced one', () => {
    const state = makeState([chatTab('old'), chatTab('new')], { activeTabId: 'agent-session:old' })

    sweepSupersededOrchestratorTabs(() => state, makeWorkstream('new'), new Set(['old']))

    expect(state.activateTab).toHaveBeenCalledWith('agent-session:new', {
      worktreeId: HOME,
      recordFocus: false
    })
    expect(state.closeUnifiedTab).toHaveBeenCalledWith('agent-session:old', CLOSE_OPTS)
    expect(state.activateTab.mock.invocationCallOrder[0]).toBeLessThan(
      state.closeUnifiedTab.mock.invocationCallOrder[0]
    )
  })

  it('activates the live tab in its own group before closing a focused stale tab in another group', () => {
    const state = makeTwoGroupState('group-1', {
      'group-1': 'agent-session:old',
      'group-2': 'agent-session:new'
    })

    sweepSupersededOrchestratorTabs(() => state, makeWorkstream('new'), new Set(['old']))

    expect(state.activateTab).toHaveBeenCalledWith('agent-session:new', {
      worktreeId: HOME,
      recordFocus: false
    })
    expect(state.focusGroup).not.toHaveBeenCalled()
    expect(state.closeUnifiedTab).toHaveBeenCalledWith('agent-session:old', CLOSE_OPTS)
    expect(state.activateTab.mock.invocationCallOrder[0]).toBeLessThan(
      state.closeUnifiedTab.mock.invocationCallOrder[0]
    )
  })

  it('does not move focus when the stale tab is showing in a group that is not focused', () => {
    const state = makeTwoGroupState('group-2', {
      'group-1': 'agent-session:old',
      'group-2': 'agent-session:new'
    })

    sweepSupersededOrchestratorTabs(() => state, makeWorkstream('new'), new Set(['old']))

    expect(state.activateTab).not.toHaveBeenCalled()
    expect(state.closeUnifiedTab).toHaveBeenCalledWith('agent-session:old', CLOSE_OPTS)
  })

  it('keeps focus on the focused group when an unfocused group shows the stale tab beside its replacement', () => {
    const state = makeState([chatTab('old'), chatTab('new')], { activeTabId: 'agent-session:old' })
    state.groupsByWorktree = {
      [HOME]: [
        ...state.groupsByWorktree[HOME],
        { id: 'group-2', worktreeId: HOME, activeTabId: null, tabOrder: [] }
      ]
    }
    state.activeGroupIdByWorktree = { [HOME]: 'group-2' }

    sweepSupersededOrchestratorTabs(() => state, makeWorkstream('new'), new Set(['old']))

    expect(state.activateTab).toHaveBeenCalledWith('agent-session:new', {
      worktreeId: HOME,
      recordFocus: false
    })
    expect(state.focusGroup).toHaveBeenCalledWith(HOME, 'group-2')
  })

  it('does not refocus a group that closing an earlier stale tab removed', () => {
    const state = makeState([])
    state.unifiedTabsByWorktree = {
      [HOME]: [
        chatTab('old', { id: 'old-1', groupId: 'group-1' }),
        chatTab('old', { id: 'old-2', groupId: 'group-2' }),
        chatTab('new', { groupId: 'group-2' })
      ]
    }
    state.groupsByWorktree = {
      [HOME]: [
        { id: 'group-1', worktreeId: HOME, activeTabId: 'old-1', tabOrder: ['old-1'] },
        {
          id: 'group-2',
          worktreeId: HOME,
          activeTabId: 'old-2',
          tabOrder: ['old-2', 'agent-session:new']
        }
      ]
    }
    state.activeGroupIdByWorktree = { [HOME]: 'group-1' }
    state.closeUnifiedTab.mockImplementation((tabId: string) => {
      if (tabId === 'old-1') {
        state.groupsByWorktree = { [HOME]: state.groupsByWorktree[HOME].slice(1) }
        state.activeGroupIdByWorktree = { [HOME]: 'group-2' }
      }
      return null
    })

    sweepSupersededOrchestratorTabs(() => state, makeWorkstream('new'), new Set(['old']))

    expect(state.closeUnifiedTab.mock.calls.map(([tabId]) => tabId)).toEqual(['old-1', 'old-2'])
    expect(state.focusGroup).not.toHaveBeenCalledWith(HOME, 'group-1')
  })

  it('leaves the replaced tab alone until a tab for the new session exists', () => {
    const state = makeState([chatTab('old')], { activeTabId: 'agent-session:old' })

    sweepSupersededOrchestratorTabs(() => state, makeWorkstream('new'), new Set(['old']))

    expect(state.closeUnifiedTab).not.toHaveBeenCalled()
    expect(state.activateTab).not.toHaveBeenCalled()
  })

  it('closes every earlier orchestrator tab, not just the previous one', () => {
    const state = makeState([chatTab('s1'), chatTab('s2'), chatTab('s3')], {
      activeTabId: 'agent-session:s2'
    })

    sweepSupersededOrchestratorTabs(() => state, makeWorkstream('s3'), new Set(['s1', 's2']))

    expect(state.closeUnifiedTab.mock.calls.map(([tabId]) => tabId)).toEqual([
      'agent-session:s1',
      'agent-session:s2'
    ])
  })

  it('never closes user chat tabs, other tabs, or terminals that share a prior session id', () => {
    const state = makeState([
      chatTab('current'),
      chatTab('user-chat'),
      chatTab('old', { id: 'terminal-1', contentType: 'terminal', agentSessionAgent: undefined })
    ])

    sweepSupersededOrchestratorTabs(() => state, makeWorkstream('current'), new Set(['old']))

    expect(state.closeUnifiedTab).not.toHaveBeenCalled()
  })

  it.each([
    ['there are no prior sessions', 'new', new Set<string>()],
    ['the workstream has no current session', null, new Set(['old'])]
  ])('does nothing when %s', (_label, current, prior) => {
    const state = makeState([chatTab('old'), chatTab('new')])

    sweepSupersededOrchestratorTabs(() => state, makeWorkstream(current), prior)

    expect(state.closeUnifiedTab).not.toHaveBeenCalled()
  })
})
