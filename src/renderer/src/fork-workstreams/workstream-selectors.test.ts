import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusEntry } from '../../../shared/agent-status-types'
import type { Workstream } from '../../../shared/fork-workstreams/workstream-types'
import { makePaneKey } from '../../../shared/stable-pane-id'
import type { TerminalTab } from '../../../shared/terminal-tab-types'
import {
  isWorkstreamHomeProjectGroup,
  selectActiveWorkstreams,
  selectDivertedWorkspaceKeys,
  selectWorkstreamHomeGroupIds,
  selectWorkstreamIdForWorkspace,
  selectWorkstreamMemberSessions,
  selectWorkstreamRollup,
  type WorkstreamSessionState
} from './workstream-selectors'

const NOW = 1_000_000_000
const LEAF_A = '11111111-1111-4111-8111-111111111111'
const LEAF_B = '22222222-2222-4222-8222-222222222222'
const PANE_A = makePaneKey('tab-a', LEAF_A)
const PANE_B = makePaneKey('tab-b', LEAF_B)

function makeWorkstream(id: string, overrides: Partial<Workstream> = {}): Workstream {
  return {
    id,
    schemaVersion: 1,
    name: id,
    slug: id,
    ownerHostId: 'local',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    archivedAt: null,
    tracker: null,
    branchBase: 'you/branch',
    settings: { workerCap: 4, defaultWorkerAgent: null },
    home: { hostId: 'local', workspaceKey: `folder:${id}`, folderPath: `/ws/${id}` },
    orchestrator: {
      agent: 'claude',
      model: null,
      agentSessionId: null,
      providerSessionId: null,
      state: 'running',
      restarts: []
    },
    runId: `run-${id}`,
    members: [],
    todos: [],
    activity: [],
    ...overrides
  }
}

function member(workspaceKey: `worktree:${string}`): Workstream['members'][number] {
  return {
    hostId: 'local',
    workspaceKey,
    ownership: 'owned',
    repoIdentity: null,
    branch: null,
    addedAt: '2026-01-01T00:00:00.000Z',
    addedBy: 'orchestrator'
  }
}

function tab(id: string, worktreeId: string): TerminalTab {
  return {
    id,
    ptyId: `pty-${id}`,
    worktreeId,
    title: 'shell',
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: NOW
  }
}

function entry(
  paneKey: string,
  tabId: string,
  worktreeId: string,
  state: AgentStatusEntry['state']
): AgentStatusEntry {
  return {
    paneKey,
    state,
    prompt: 'do the thing',
    updatedAt: NOW,
    stateStartedAt: NOW - 5_000,
    stateHistory: [],
    agentType: 'claude',
    tabId,
    worktreeId
  }
}

function layout(leafId: string, tabId: string) {
  return {
    root: { type: 'leaf' as const, leafId },
    activeLeafId: leafId,
    expandedLeafId: null,
    ptyIdsByLeafId: { [leafId]: `pty-${tabId}` }
  }
}

function makeState(
  workstreams: Workstream[],
  overrides: Partial<WorkstreamSessionState> = {}
): WorkstreamSessionState {
  return {
    workstreamsById: Object.fromEntries(
      workstreams.map((workstream) => [workstream.id, workstream])
    ),
    tabsByWorktree: { 'wt-a': [tab('tab-a', 'wt-a')], 'wt-b': [tab('tab-b', 'wt-b')] },
    agentStatusByPaneKey: {
      [PANE_A]: entry(PANE_A, 'tab-a', 'wt-a', 'working'),
      [PANE_B]: entry(PANE_B, 'tab-b', 'wt-b', 'done')
    },
    retainedAgentsByPaneKey: {},
    migrationUnsupportedByPtyId: {},
    runtimeAgentOrchestrationByPaneKey: {},
    terminalLayoutsByTabId: { 'tab-a': layout(LEAF_A, 'tab-a'), 'tab-b': layout(LEAF_B, 'tab-b') },
    ptyIdsByTabId: { 'tab-a': ['pty-tab-a'], 'tab-b': ['pty-tab-b'] },
    runtimePaneTitlesByTabId: { 'tab-a': { 0: 'shell' }, 'tab-b': { 0: 'shell' } },
    acknowledgedAgentsByPaneKey: {},
    pendingAsksByPaneKey: {},
    agentStatusEpoch: 1,
    ...overrides
  }
}

describe('workstream selectors', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  describe('selectActiveWorkstreams', () => {
    it('drops archived workstreams and sorts by creation time', () => {
      const state = makeState([
        makeWorkstream('ws_new', { createdAt: '2026-03-01T00:00:00.000Z' }),
        makeWorkstream('ws_old', { createdAt: '2026-01-01T00:00:00.000Z' }),
        makeWorkstream('ws_gone', { archivedAt: '2026-02-01T00:00:00.000Z' })
      ])

      const active = selectActiveWorkstreams(state)

      expect(active.map((workstream) => workstream.id)).toEqual(['ws_old', 'ws_new'])
      expect(selectActiveWorkstreams(state)).toBe(active)
    })
  })

  describe('diversion', () => {
    it('returns the same Set identity while the workstreams are unchanged', () => {
      const state = makeState([makeWorkstream('ws_a', { members: [member('worktree:wt-a')] })])

      const first = selectDivertedWorkspaceKeys(state, 'local')

      expect(first).toEqual(new Set(['folder:ws_a', 'worktree:wt-a']))
      expect(selectDivertedWorkspaceKeys({ ...state }, 'local')).toBe(first)
      expect(selectDivertedWorkspaceKeys(state, 'ssh:other')).toEqual(new Set())
    })

    it('builds a new Set once the workstreams change', () => {
      const state = makeState([makeWorkstream('ws_a')])
      const first = selectDivertedWorkspaceKeys(state, 'local')

      const next = makeState([makeWorkstream('ws_a', { members: [member('worktree:wt-a')] })])

      expect(selectDivertedWorkspaceKeys(next, 'local')).not.toBe(first)
    })

    it('names the workstream that claims a workspace', () => {
      const state = makeState([
        makeWorkstream('ws_a', { members: [member('worktree:wt-a')] }),
        makeWorkstream('ws_b', { archivedAt: '2026-02-01T00:00:00.000Z' })
      ])

      expect(selectWorkstreamIdForWorkspace(state, 'local', 'worktree:wt-a')).toBe('ws_a')
      expect(selectWorkstreamIdForWorkspace(state, 'local', 'folder:ws_b')).toBeNull()
      expect(selectWorkstreamIdForWorkspace(state, 'local', 'worktree:unknown')).toBeNull()
    })
  })

  describe('rollup', () => {
    const workstream = makeWorkstream('ws_a', {
      members: [member('worktree:wt-a'), member('worktree:wt-b')]
    })

    it('counts a working member session as working and a finished one as done', () => {
      const state = makeState([workstream])

      expect(selectWorkstreamRollup(state, 'ws_a')).toEqual({ needsYou: 0, working: 1, done: 1 })
    })

    it('counts a session with a pending ask as needing you', () => {
      const state = makeState([workstream], {
        pendingAsksByPaneKey: {
          [PANE_A]: [
            { askId: 'ask-1', paneKey: PANE_A, status: 'pending', spec: null, partial: {} }
          ]
        }
      })

      expect(selectWorkstreamRollup(state, 'ws_a')).toEqual({ needsYou: 1, working: 0, done: 1 })
    })

    it('ignores asks that already reached a terminal status', () => {
      const state = makeState([workstream], {
        pendingAsksByPaneKey: {
          [PANE_A]: [
            { askId: 'ask-1', paneKey: PANE_A, status: 'answered', spec: null, partial: {} }
          ]
        }
      })

      expect(selectWorkstreamRollup(state, 'ws_a')).toEqual({ needsYou: 0, working: 1, done: 1 })
    })

    it('reuses the previous rollup object while the counts hold', () => {
      const state = makeState([workstream])
      const first = selectWorkstreamRollup(state, 'ws_a')

      expect(selectWorkstreamRollup({ ...state }, 'ws_a')).toBe(first)
    })

    it('is empty for an unknown workstream', () => {
      expect(selectWorkstreamRollup(makeState([]), 'ws_missing')).toEqual({
        needsYou: 0,
        working: 0,
        done: 0
      })
    })
  })

  describe('member sessions', () => {
    it('lists each member session with its workspace and phase, reusing the array while unchanged', () => {
      const state = makeState([
        makeWorkstream('ws_a', { members: [member('worktree:wt-a'), member('worktree:wt-b')] })
      ])

      const sessions = selectWorkstreamMemberSessions(state, 'ws_a')

      expect(sessions).toMatchObject([
        { paneKey: PANE_A, workspaceKey: 'worktree:wt-a', hostId: 'local', phase: 'working' },
        { paneKey: PANE_B, workspaceKey: 'worktree:wt-b', hostId: 'local', phase: 'done' }
      ])
      expect(selectWorkstreamMemberSessions({ ...state }, 'ws_a')).toBe(sessions)
    })

    describe('in the home workspace', () => {
      const homeKey = 'worktree:wt-a'
      const withOrchestrator = (agentSessionId: string | null): Workstream => {
        const base = makeWorkstream('ws_a', {
          home: { hostId: 'local', workspaceKey: homeKey, folderPath: '/ws/ws_a' },
          members: [member('worktree:wt-b')]
        })
        return { ...base, orchestrator: { ...base.orchestrator, agentSessionId } }
      }

      it('lists only the current orchestrator session from the home, not earlier ones', () => {
        const state = makeState([withOrchestrator('another-session')])

        expect(selectWorkstreamMemberSessions(state, 'ws_a')).toMatchObject([
          { paneKey: PANE_B, workspaceKey: 'worktree:wt-b' }
        ])
        expect(selectWorkstreamRollup(state, 'ws_a')).toEqual({ needsYou: 0, working: 0, done: 1 })
      })

      it('keeps the current orchestrator session', () => {
        const state = makeState([withOrchestrator(PANE_A)])

        expect(selectWorkstreamMemberSessions(state, 'ws_a').map((s) => s.paneKey)).toEqual([
          PANE_A,
          PANE_B
        ])
      })

      it('leaves the orchestrator out of the rollup', () => {
        const state = makeState([withOrchestrator(PANE_A)])

        expect(selectWorkstreamRollup(state, 'ws_a')).toEqual({ needsYou: 0, working: 0, done: 1 })
      })

      it('rolls up to zero when only the orchestrator has a session', () => {
        const solo = withOrchestrator(PANE_A)
        solo.members = []
        const state = makeState([solo])

        expect(selectWorkstreamMemberSessions(state, 'ws_a')).toHaveLength(1)
        expect(selectWorkstreamRollup(state, 'ws_a')).toEqual({ needsYou: 0, working: 0, done: 0 })
      })
    })
  })

  describe('home project groups', () => {
    it('collects the groups that hold active home folders', () => {
      const withGroup = makeWorkstream('ws_a')
      withGroup.home.projectGroupId = 'group-1'
      const state = makeState([withGroup, makeWorkstream('ws_b')])

      expect([...selectWorkstreamHomeGroupIds(state)]).toEqual(['group-1'])
    })

    it('hides a group by id, or the Workstreams group the service creates', () => {
      const ids = new Set(['group-1'])

      expect(
        isWorkstreamHomeProjectGroup({ id: 'group-1', name: 'x', parentPath: null }, ids)
      ).toBe(true)
      expect(
        isWorkstreamHomeProjectGroup(
          { id: 'g2', name: 'Workstreams', parentPath: '/Users/me/quirky/workstreams' },
          new Set()
        )
      ).toBe(true)
      expect(
        isWorkstreamHomeProjectGroup(
          { id: 'g3', name: 'Workstreams', parentPath: '/Users/me/code' },
          new Set()
        )
      ).toBe(false)
      expect(
        isWorkstreamHomeProjectGroup(
          { id: 'g4', name: 'Billing', parentPath: '/Users/me/workstreams' },
          new Set()
        )
      ).toBe(false)
    })
  })
})
