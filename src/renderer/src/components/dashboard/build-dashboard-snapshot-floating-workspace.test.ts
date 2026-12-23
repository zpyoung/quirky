import { describe, expect, it } from 'vitest'
import type { AgentStatusEntry } from '../../../../shared/agent-status-types'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/constants'
import { makePaneKey } from '../../../../shared/stable-pane-id'
import type { TerminalTab } from '../../../../shared/terminal-tab-types'
import {
  buildDashboardBucketCounts,
  createDashboardBucketCountsCache
} from './build-dashboard-bucket-counts'
import { buildDashboardSnapshot, type DashboardSnapshotState } from './build-dashboard-snapshot'

const NOW = 2_000_000_000
const LEAF_ID = '11111111-1111-4111-8111-111111111111'
const TAB_ID = 'coordinator-tab'
const PANE_KEY = makePaneKey(TAB_ID, LEAF_ID)

function state(): DashboardSnapshotState {
  return {
    repos: [],
    worktreesByRepo: {},
    tabsByWorktree: {},
    agentStatusByPaneKey: {},
    retainedAgentsByPaneKey: {},
    migrationUnsupportedByPtyId: {},
    runtimeAgentOrchestrationByPaneKey: {},
    terminalLayoutsByTabId: {},
    ptyIdsByTabId: {},
    runtimePaneTitlesByTabId: {},
    acknowledgedAgentsByPaneKey: {},
    settings: null
  }
}

function entry(tabId = TAB_ID): AgentStatusEntry {
  return {
    paneKey: makePaneKey(tabId, LEAF_ID),
    tabId,
    worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
    agentType: 'claude',
    state: 'working',
    prompt: 'Coordinate notes across the service and web repos',
    lastAssistantMessage: 'Checking the web worker progress',
    updatedAt: NOW,
    stateStartedAt: NOW - 60_000,
    stateHistory: []
  }
}

function withTerminal(base: DashboardSnapshotState = state()): DashboardSnapshotState {
  const tab: TerminalTab = {
    id: TAB_ID,
    worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
    ptyId: 'pty-coordinator',
    title: 'claude',
    customTitle: 'Notes on changes · Orchestrator',
    color: null,
    createdAt: NOW,
    sortOrder: 0
  }
  return {
    ...base,
    tabsByWorktree: { [FLOATING_TERMINAL_WORKTREE_ID]: [tab] },
    agentStatusByPaneKey: { [PANE_KEY]: entry() },
    terminalLayoutsByTabId: {
      [TAB_ID]: {
        root: { type: 'leaf', leafId: LEAF_ID },
        activeLeafId: LEAF_ID,
        expandedLeafId: null,
        ptyIdsByLeafId: { [LEAF_ID]: 'pty-coordinator' }
      }
    },
    ptyIdsByTabId: { [TAB_ID]: ['pty-coordinator'] }
  }
}

describe('dashboard floating workspace agents', () => {
  it('shows a plugin coordinator with its workstream name, task, progress and terminal target', () => {
    const current = withTerminal()
    const snapshot = buildDashboardSnapshot(current, NOW)

    expect(snapshot.cards).toHaveLength(1)
    expect(snapshot.cards[0]).toMatchObject({
      paneKey: PANE_KEY,
      worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
      repoId: FLOATING_TERMINAL_WORKTREE_ID,
      repoName: 'Floating workspace',
      worktreeName: 'Floating workspace',
      workspaceKind: 'folder',
      hostKind: 'local',
      executionHostId: 'local',
      conversationName: 'Notes on changes · Orchestrator',
      task: 'Coordinate notes across the service and web repos',
      lastAgentMessage: 'Checking the web worker progress',
      bucket: 'working',
      tabId: TAB_ID,
      leafId: LEAF_ID,
      ptyId: 'pty-coordinator'
    })
    expect(snapshot.launchableAgentsByWorktreeId).toEqual({})
    expect(snapshot.filterOptions?.projects).toContainEqual({
      id: FLOATING_TERMINAL_WORKTREE_ID,
      label: 'Floating workspace'
    })
    expect(buildDashboardBucketCounts(current, NOW)).toEqual({
      attention: 0,
      working: 1,
      done: 0,
      idle: 0
    })
  })

  it('discovers and removes floating agents after the sidebar count cache is warm', () => {
    const cache = createDashboardBucketCountsCache()
    const empty = state()
    expect(buildDashboardBucketCounts(empty, NOW, cache, 1).working).toBe(0)

    const current = withTerminal(empty)
    expect(buildDashboardBucketCounts(current, NOW, cache, 1).working).toBe(1)
    expect(cache.byWorktree.has(FLOATING_TERMINAL_WORKTREE_ID)).toBe(true)
    expect(buildDashboardBucketCounts(current, NOW, cache, 1).working).toBe(1)
    expect(cache.lastComputedWorktreeIds).toEqual([])

    expect(buildDashboardBucketCounts(empty, NOW, cache, 1).working).toBe(0)
    expect(cache.byWorktree.has(FLOATING_TERMINAL_WORKTREE_ID)).toBe(false)
    expect(buildDashboardSnapshot(empty, NOW).filterOptions?.projects).toEqual([])
  })

  it('includes structured coordinators without a legacy terminal bucket', () => {
    const empty = state()
    const current: DashboardSnapshotState = {
      ...empty,
      unifiedTabsByWorktree: {
        [FLOATING_TERMINAL_WORKTREE_ID]: [
          {
            id: TAB_ID,
            entityId: 'coordinator-session',
            groupId: 'floating-group',
            worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
            contentType: 'agent-session',
            label: 'Notes on changes · Orchestrator',
            customLabel: null,
            color: null,
            sortOrder: 0,
            createdAt: NOW,
            isPinned: false,
            agentSessionAgent: 'claude'
          }
        ]
      },
      agentStatusByPaneKey: { [PANE_KEY]: { ...entry(), chatProvider: true } }
    }
    const cache = createDashboardBucketCountsCache()
    buildDashboardBucketCounts(empty, NOW, cache, 1)

    const snapshot = buildDashboardSnapshot(current, NOW)

    expect(snapshot.cards).toHaveLength(1)
    expect(snapshot.cards[0]).toMatchObject({
      paneKey: PANE_KEY,
      worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
      bucket: 'working',
      chatProvider: true,
      ptyId: null
    })
    expect(snapshot.launchableAgentsByWorktreeId).toEqual({})
    expect(buildDashboardBucketCounts(current, NOW, cache, 1).working).toBe(1)
    expect(buildDashboardBucketCounts(empty, NOW, cache, 1).working).toBe(0)
    expect(cache.byWorktree.has(FLOATING_TERMINAL_WORKTREE_ID)).toBe(false)
  })
})
