import { describe, expect, it } from 'vitest'
import type { AgentStatusEntry } from '../../../../shared/agent-status-types'
import type { Repo } from '../../../../shared/repo-types'
import type { TerminalTab } from '../../../../shared/terminal-tab-types'
import type { DetectedWorktree, Worktree } from '../../../../shared/worktree/types'
import { makePaneKey } from '../../../../shared/stable-pane-id'
import { buildDashboardSnapshot, type DashboardSnapshotState } from './build-dashboard-snapshot'
import {
  buildDashboardBucketCounts,
  createDashboardBucketCountsCache
} from './build-dashboard-bucket-counts'
import { dashboardSessionWorktree } from './dashboard-session-workspaces'

const NOW = 2_000_000_000
const REPO_ID = 'e30a1185-d479-4565-bd12-82c1ef8edb7d'
const REVIEW_PATH =
  '/Users/zpyoung/.workday-copy/home/quirky/workspaces/workday-runewright/run-time'
const WORKTREE_ID = `${REPO_ID}::${REVIEW_PATH}`
const TAB_ID = 'run-time-reviewer'
const LEAF_ID = '11111111-1111-4111-8111-111111111111'
const PANE_KEY = makePaneKey(TAB_ID, LEAF_ID)
const PROMPT =
  'Runewright #43 shows how long a run lasted. I started that one myself. Have a Codex review it, then merge it when the mac checks are green.'
const TITLE = 'Review flaky run-time test'
const REPO: Repo = {
  id: REPO_ID,
  path: '/Users/zpyoung/.workday-copy/projects/workday-runewright',
  displayName: 'workday-runewright',
  badgeColor: '',
  addedAt: 0
}

function reviewer(): AgentStatusEntry {
  return {
    paneKey: PANE_KEY,
    tabId: TAB_ID,
    worktreeId: WORKTREE_ID,
    state: 'working',
    agentType: 'codex',
    prompt: PROMPT,
    terminalTitle: TITLE,
    stateStartedAt: NOW - 9 * 60_000,
    updatedAt: NOW,
    stateHistory: []
  }
}

function reviewTab(): TerminalTab {
  return {
    id: TAB_ID,
    worktreeId: WORKTREE_ID,
    title: TITLE,
    customTitle: null,
    ptyId: 'review-pty',
    color: null,
    sortOrder: 0,
    createdAt: NOW - 9 * 60_000
  }
}

function checkout(): Worktree {
  const worktree = dashboardSessionWorktree(REPO, WORKTREE_ID)
  if (!worktree) {
    throw new Error('The evidence must have a valid checkout locator')
  }
  return { ...worktree, head: '90304da', branch: 'refs/heads/zpyoung/run-time', linkedPR: 43 }
}

function state(): DashboardSnapshotState {
  return {
    repos: [REPO],
    worktreesByRepo: {},
    tabsByWorktree: {},
    agentStatusByPaneKey: { [PANE_KEY]: reviewer() },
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

function detected(worktree: Worktree): DetectedWorktree {
  return { ...worktree, ownership: 'external', visible: false, selectedCheckout: false }
}

function listing(worktrees: DetectedWorktree[]) {
  return { repoId: REPO_ID, authoritative: true, source: 'git' as const, worktrees }
}

describe('agents in workspaces outside the sidebar inventory', () => {
  it('shows the Runewright reviewer before its tab or checkout inventory arrives', () => {
    const input = state()
    const snapshot = buildDashboardSnapshot(input, NOW)
    expect(snapshot.cards).toEqual([
      expect.objectContaining({
        paneKey: PANE_KEY,
        agentType: 'codex',
        bucket: 'working',
        repoName: 'workday-runewright',
        worktreeId: WORKTREE_ID,
        worktreeName: 'run-time',
        conversationName: TITLE,
        lastUserMessage: PROMPT,
        executionHostId: 'local',
        ptyId: null,
        hasReview: false
      })
    ])
    expect(buildDashboardBucketCounts(input, NOW)).toEqual({
      attention: 0,
      working: 1,
      done: 0,
      idle: 0
    })
    expect(snapshot.launchableAgentsByWorktreeId).toEqual({})
    expect(input.worktreesByRepo).toEqual({})
    expect(input.tabsByWorktree).toEqual({})
  })

  it('uses detected metadata and a real live terminal without importing the hidden worktree', () => {
    const input = state()
    input.detectedWorktreesByRepo = { [REPO_ID]: listing([detected(checkout())]) }
    input.tabsByWorktree = { [WORKTREE_ID]: [reviewTab()] }
    input.terminalLayoutsByTabId = {
      [TAB_ID]: {
        root: { type: 'leaf', leafId: LEAF_ID },
        activeLeafId: LEAF_ID,
        expandedLeafId: null,
        ptyIdsByLeafId: { [LEAF_ID]: 'review-pty' }
      }
    }
    input.ptyIdsByTabId = { [TAB_ID]: ['review-pty'] }
    expect(buildDashboardSnapshot(input, NOW).cards).toEqual([
      expect.objectContaining({ paneKey: PANE_KEY, ptyId: 'review-pty', hasReview: true })
    ])
    input.worktreesByRepo = { [REPO_ID]: [checkout()] }
    expect(buildDashboardSnapshot(input, NOW).cards).toHaveLength(1)
  })

  it('discovers a title-only terminal even when no agent hook status has arrived', () => {
    const input = state()
    input.agentStatusByPaneKey = {}
    input.tabsByWorktree = { [WORKTREE_ID]: [reviewTab()] }
    input.terminalLayoutsByTabId = {
      [TAB_ID]: {
        root: { type: 'leaf', leafId: LEAF_ID },
        activeLeafId: LEAF_ID,
        expandedLeafId: null,
        ptyIdsByLeafId: { [LEAF_ID]: 'review-pty' }
      }
    }
    input.ptyIdsByTabId = { [TAB_ID]: ['review-pty'] }
    input.runtimePaneTitlesByTabId = { [TAB_ID]: { 1: 'Codex' } }
    expect(buildDashboardSnapshot(input, NOW).cards).toEqual([
      expect.objectContaining({ agentType: 'codex', worktreeName: 'run-time' })
    ])
  })

  it('updates warm sidebar counts when an unlisted reviewer arrives, finishes, and is removed', () => {
    const cache = createDashboardBucketCountsCache()
    const empty = { ...state(), agentStatusByPaneKey: {} }
    expect(buildDashboardBucketCounts(empty, NOW, cache, 1).working).toBe(0)
    const working = state()
    expect(buildDashboardBucketCounts(working, NOW, cache, 1).working).toBe(1)
    const completed: AgentStatusEntry = { ...reviewer(), state: 'done' }
    const retained: DashboardSnapshotState = {
      ...working,
      agentStatusByPaneKey: {},
      retainedAgentsByPaneKey: {
        [PANE_KEY]: {
          entry: completed,
          worktreeId: WORKTREE_ID,
          tab: reviewTab(),
          agentType: 'codex',
          startedAt: completed.stateStartedAt
        }
      }
    }
    expect(buildDashboardBucketCounts(retained, NOW, cache, 1).done).toBe(1)
    expect(buildDashboardSnapshot(retained, NOW).cards[0]?.bucket).toBe('done')
    expect(buildDashboardBucketCounts(empty, NOW, cache, 1).done).toBe(0)
    expect(cache.byWorktree.has(WORKTREE_ID)).toBe(false)
  })

  it.each(['local', 'ssh:build-mac', 'runtime:build-mac'] as const)(
    'preserves %s ownership when the visible inventory has not hydrated',
    (executionHostId) => {
      const input = state()
      input.repos = [{ ...REPO, executionHostId }]
      expect(buildDashboardSnapshot(input, NOW).cards[0]).toMatchObject({ executionHostId })
    }
  )

  it.each([
    { hostId: 'runtime:build-mac', hostKind: 'remote' },
    { hostId: 'local', hostKind: 'local' }
  ] as const)('honors a detected $hostId override of an SSH repo', ({ hostId, hostKind }) => {
    const input = state()
    input.repos = [{ ...REPO, connectionId: 'ssh-mac' }]
    input.detectedWorktreesByRepo = {
      [REPO_ID]: listing([detected({ ...checkout(), hostId })])
    }
    const snapshot = buildDashboardSnapshot(input, NOW)
    expect(snapshot.cards[0]).toMatchObject({ executionHostId: hostId, hostKind })
    expect(snapshot.launchableAgentsByWorktreeId).toEqual({})
  })

  it('respects detected host metadata and excludes archived or unrelated empty worktrees', () => {
    const input = state()
    const remote = detected({ ...checkout(), hostId: 'runtime:build-mac' })
    input.detectedWorktreesByRepo = {
      [REPO_ID]: listing([
        remote,
        detected({ ...checkout(), id: `${REPO_ID}::/empty`, path: '/empty' })
      ])
    }
    expect(buildDashboardSnapshot(input, NOW).cards[0]).toMatchObject({
      executionHostId: 'runtime:build-mac',
      hostKind: 'remote'
    })
    expect(buildDashboardSnapshot(input, NOW).workspaces).toHaveLength(1)
    input.detectedWorktreesByRepo = {
      [REPO_ID]: listing([{ ...remote, isArchived: true }])
    }
    expect(buildDashboardSnapshot(input, NOW).cards).toEqual([])
    input.worktreesByRepo = { [REPO_ID]: [{ ...checkout(), isArchived: true }] }
    input.detectedWorktreesByRepo = {}
    expect(buildDashboardSnapshot(input, NOW).cards).toEqual([])
  })

  it('does not guess an owner when the repository is missing or published by two hosts', () => {
    const input = state()
    input.repos = []
    expect(buildDashboardSnapshot(input, NOW).cards).toEqual([])
    input.repos = [REPO, { ...REPO, executionHostId: 'runtime:build-mac' }]
    expect(buildDashboardSnapshot(input, NOW).cards).toEqual([])
  })
})
