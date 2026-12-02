import { describe, expect, it, vi } from 'vitest'
import type { Workstream } from '../../../shared/fork-workstreams/workstream-types'
import type { Tab } from '../../../shared/tab-types'
import {
  closeSupersededOrchestratorTabs,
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
  {
    activeWorktreeId = HOME,
    activeTabId = null
  }: { activeWorktreeId?: string; activeTabId?: string | null } = {}
): OrchestratorTabsState & { closeUnifiedTab: ReturnType<typeof vi.fn> } {
  return {
    activeWorktreeId,
    unifiedTabsByWorktree: { [HOME]: tabs },
    groupsByWorktree: {
      [HOME]: [
        { id: 'group-1', worktreeId: HOME, activeTabId, tabOrder: tabs.map((tab) => tab.id) }
      ]
    },
    closeUnifiedTab: vi.fn(() => null)
  }
}

describe('closeSupersededOrchestratorTabs', () => {
  it('closes the unfocused chat tab bound to the replaced session', () => {
    const state = makeState([chatTab('old'), chatTab('new')], { activeTabId: 'agent-session:new' })

    closeSupersededOrchestratorTabs(state, makeWorkstream('old'), makeWorkstream('new'))

    expect(state.closeUnifiedTab).toHaveBeenCalledTimes(1)
    expect(state.closeUnifiedTab).toHaveBeenCalledWith('agent-session:old', {
      preserveWorktreeSelection: true
    })
  })

  it('leaves the replaced session tab alone while the user is looking at it', () => {
    const state = makeState([chatTab('old'), chatTab('new')], { activeTabId: 'agent-session:old' })

    closeSupersededOrchestratorTabs(state, makeWorkstream('old'), makeWorkstream('new'))

    expect(state.closeUnifiedTab).not.toHaveBeenCalled()
  })

  it('closes it when the home workspace is not the one on screen', () => {
    const state = makeState([chatTab('old'), chatTab('new')], {
      activeWorktreeId: 'repo::/other',
      activeTabId: 'agent-session:old'
    })

    closeSupersededOrchestratorTabs(state, makeWorkstream('old'), makeWorkstream('new'))

    expect(state.closeUnifiedTab).toHaveBeenCalledWith('agent-session:old', {
      preserveWorktreeSelection: true
    })
  })

  it('never closes other tabs, including terminals that share the session id', () => {
    const state = makeState([
      chatTab('current'),
      chatTab('unrelated'),
      chatTab('old', { id: 'terminal-1', contentType: 'terminal', agentSessionAgent: undefined })
    ])

    closeSupersededOrchestratorTabs(state, makeWorkstream('old'), makeWorkstream('current'))

    expect(state.closeUnifiedTab).not.toHaveBeenCalled()
  })

  it.each([
    ['the session did not change', 'same', 'same'],
    ['there was no previous session', null, 'new']
  ])('does nothing when %s', (_label, before, after) => {
    const state = makeState([chatTab('same'), chatTab('new')])

    closeSupersededOrchestratorTabs(state, makeWorkstream(before), makeWorkstream(after))

    expect(state.closeUnifiedTab).not.toHaveBeenCalled()
  })
})
