// @vitest-environment happy-dom

import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { Workstream } from '../../../../shared/fork-workstreams/workstream-types'
import type { RuntimeEnvironmentStatus } from '../../../../shared/runtime-host-status'
import type { Tab } from '../../../../shared/tab-types'
import type { TerminalTab } from '../../../../shared/terminal-tab-types'
import { useAppStore } from '@/store'
import type { TabBarProps } from './tab-bar-props'
import { useTabBarItemProjection } from './use-tab-bar-item-projection'

const NOOP = (): void => {}

function terminalTab(id: string, sortOrder: number): TerminalTab & { unifiedTabId?: string } {
  return {
    id,
    unifiedTabId: `unified-${id}`,
    ptyId: null,
    worktreeId: 'wt-1',
    title: 'zsh',
    customTitle: null,
    color: null,
    sortOrder,
    createdAt: 0
  }
}

/** Rebuilt per call, like the store's tab list: equal content, never the same objects. */
function buildProps(ids: string[]): TabBarProps {
  return {
    tabs: ids.map((id, index) => terminalTab(id, index)),
    tabBarOrder: [...ids],
    activeTabId: ids[0] ?? null,
    activeTabType: 'terminal',
    worktreeId: 'wt-1',
    expandedPaneByTabId: {},
    onActivate: NOOP,
    onClose: NOOP,
    onCloseOthers: NOOP,
    onCloseToRight: NOOP,
    onCloseToLeft: NOOP,
    onNewTerminalTab: NOOP,
    onNewBrowserTab: NOOP,
    onSetCustomTitle: NOOP,
    onSetTabColor: NOOP,
    onTogglePaneExpand: NOOP
  }
}

function renderProjection(initialIds: string[]): {
  sortableIds: () => string[]
  rerenderWith: (ids: string[]) => void
} {
  const { result, rerender } = renderHook(
    (ids: string[]) =>
      useTabBarItemProjection({
        props: buildProps(ids),
        resolvedGroupId: 'group-1',
        unifiedTabs: [],
        unifiedTabByVisibleId: new Map(),
        generatedTabTitlesEnabled: false,
        statusByRelativePath: new Map()
      }),
    { initialProps: initialIds }
  )
  return {
    sortableIds: () => result.current.sortableIds,
    rerenderWith: (ids) => rerender(ids)
  }
}

describe('tab strip sortable ids', () => {
  it('hands dnd-kit the same array while the ids are unchanged', () => {
    const projection = renderProjection(['term-1', 'term-2'])
    const first = projection.sortableIds()

    projection.rerenderWith(['term-1', 'term-2'])

    // A new array here re-renders every tab through dnd-kit's context, even with identical ids.
    expect(projection.sortableIds()).toBe(first)
  })

  it('hands dnd-kit a new array when a tab is added', () => {
    const projection = renderProjection(['term-1', 'term-2'])

    projection.rerenderWith(['term-1', 'term-2', 'term-3'])

    expect(projection.sortableIds()).toEqual(['term-1', 'term-2', 'term-3'])
  })

  it('hands dnd-kit a new array when the tabs are reordered', () => {
    const projection = renderProjection(['term-1', 'term-2'])

    projection.rerenderWith(['term-2', 'term-1'])

    expect(projection.sortableIds()).toEqual(['term-2', 'term-1'])
  })
})

describe('workstream session tabs', () => {
  type AgentSessionTab = Tab & { contentType: 'agent-session' }

  function sessionTab(id: string, entityId: string): AgentSessionTab {
    return {
      id,
      entityId,
      groupId: 'group-1',
      worktreeId: 'wt-1',
      contentType: 'agent-session',
      label: entityId,
      customLabel: null,
      color: null,
      sortOrder: 0,
      createdAt: 0,
      agentSessionAgent: 'claude'
    }
  }

  function workstreamWithSessions(orchestrator: string, liaison: string): Workstream {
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
      home: { hostId: 'local', workspaceKey: 'folder:ws_a', folderPath: '/ws/ws_a' },
      orchestrator: {
        agent: 'claude',
        model: null,
        agentSessionId: orchestrator,
        providerSessionId: null,
        state: 'running',
        restarts: []
      },
      liaison: {
        agent: 'claude',
        model: null,
        agentSessionId: liaison,
        providerSessionId: null,
        runId: 'run-1',
        state: 'running',
        restarts: []
      },
      runId: 'run-1',
      members: [],
      todos: [],
      activity: []
    }
  }

  function hostStatus(capabilities: string[]): RuntimeEnvironmentStatus {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the selector reads only `status.capabilities` from a host status.
    return { status: { capabilities }, checkedAt: 1 } as unknown as RuntimeEnvironmentStatus
  }

  function visibleItemIds(agentSessionTabs: AgentSessionTab[]): string[] {
    const { result } = renderHook(() =>
      useTabBarItemProjection({
        props: {
          ...buildProps(['term-1']),
          agentSessionTabs,
          tabBarOrder: ['term-1', ...agentSessionTabs.map((tab) => tab.id)]
        },
        resolvedGroupId: 'group-1',
        unifiedTabs: [],
        unifiedTabByVisibleId: new Map(),
        generatedTabTitlesEnabled: false,
        statusByRelativePath: new Map()
      })
    )
    return result.current.orderedItems.map((item) => item.id)
  }

  const chats = [
    sessionTab('tab-orch', 'orch-session'),
    sessionTab('tab-liaison', 'liaison-session'),
    sessionTab('tab-mine', 'my-session')
  ]

  afterEach(() => {
    act(() => {
      useAppStore.setState(useAppStore.getInitialState(), true)
    })
  })

  it('leaves the orchestrator and liaison chats out of the tab strip', () => {
    act(() => {
      useAppStore.setState({
        workstreamsById: { ws_a: workstreamWithSessions('orch-session', 'liaison-session') }
      })
    })

    expect(visibleItemIds(chats)).toEqual(['term-1', 'tab-mine'])
  })

  it('shows every chat when no workstream owns a session', () => {
    expect(visibleItemIds(chats)).toEqual(['term-1', 'tab-orch', 'tab-liaison', 'tab-mine'])
  })

  it('shows every chat for a workstream on a host that predates the liaison', () => {
    act(() => {
      useAppStore.setState({
        workstreamsById: { ws_a: workstreamWithSessions('orch-session', 'liaison-session') },
        workstreamOwnerEnvironmentById: { ws_a: 'env-old' },
        runtimeStatusByEnvironmentId: new Map([['env-old', hostStatus(['workstreams.v1'])]])
      })
    })

    expect(visibleItemIds(chats)).toEqual(['term-1', 'tab-orch', 'tab-liaison', 'tab-mine'])
  })
})
