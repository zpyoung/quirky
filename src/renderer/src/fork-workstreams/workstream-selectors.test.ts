import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusEntry } from '../../../shared/agent-status-types'
import type {
  Decision,
  StandingRule
} from '../../../shared/fork-workstreams/workstream-decision-types'
import type { AskStatus } from '../../../shared/fork-ask-question-tool/ask-answer-envelope'
import type { AskCardModel } from '../store/slices/fork-ask-question-tool/asks'
import type { Workstream } from '../../../shared/fork-workstreams/workstream-types'
import type { RuntimeEnvironmentStatus } from '../../../shared/runtime-host-status'
import {
  structuredAgentSessionPaneKey,
  structuredAgentSessionTabId
} from '../../../shared/structured-agent-session-projection'
import { makePaneKey } from '../../../shared/stable-pane-id'
import type { TerminalTab } from '../../../shared/terminal-tab-types'
import {
  isWorkstreamHomeProjectGroup,
  selectActiveRules,
  selectActiveOneOffByWorkspace,
  selectActiveWorkstreams,
  selectDivertedWorkspaceKeys,
  selectLiaisonState,
  selectListedWorkstreams,
  selectOneOffWaitingDecisionCount,
  selectWaitingDecisionCount,
  selectWorkstreamDecisions,
  selectWorkstreamHasDashboard,
  selectWorkstreamHomeHostId,
  selectWorkstreamLiaisonCapable,
  selectWorkstreamOneOffCapable,
  selectWorkstreamHomeGroupIds,
  selectWorkstreamIdForWorkspace,
  selectWorkstreamMemberSessions,
  selectWorkstreamRollup,
  type WorkstreamSessionState
} from './workstream-selectors'
import {
  selectWorkstreamQuestions,
  selectWorkstreamRowSignal
} from './workstream-question-selectors'

const NOW = 1_000_000_000

function decision(number: number, overrides: Partial<Decision> = {}): Decision {
  const at = `2026-12-03T10:${String(number).padStart(2, '0')}:00.000Z`
  return {
    id: `dec_${number}`,
    number,
    question: `Question ${number}?`,
    options: [],
    presented: null,
    refs: { todoIds: [], workerSessionIds: [] },
    floor: null,
    source: { kind: 'orchestrator', workerSessionId: null, requestId: null },
    state: 'settled',
    askId: null,
    batchId: null,
    sentAt: null,
    settlement: { by: 'user', optionId: null, text: 'yes', precedentId: null, reopened: false, at },
    history: [],
    retired: false,
    createdAt: at,
    updatedAt: at,
    ...overrides
  }
}

function rule(id: string, removedAt: string | null): StandingRule {
  return {
    id,
    text: id,
    createdBy: 'user',
    fromDecisionId: null,
    createdAt: '2026-12-03T09:00:00.000Z',
    removedAt
  }
}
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

  describe('one-off runs', () => {
    function oneOff(
      workspaceKey: `worktree:${string}`,
      hostId = 'local'
    ): NonNullable<Workstream['oneOff']> {
      return {
        workspaceKey,
        hostId,
        workspaceLabel: 'branch',
        goal: 'fix it',
        startedBy: 'user',
        startedAt: '2026-01-01T00:00:00.000Z',
        outcome: null,
        prUrl: null
      }
    }

    it('lists active workstreams without one-off runs and keeps the array identity', () => {
      const state = makeState([
        makeWorkstream('ws_plain'),
        makeWorkstream('ws_run', { oneOff: oneOff('worktree:wt-a') }),
        makeWorkstream('ws_gone', { archivedAt: '2026-02-01T00:00:00.000Z' })
      ])

      const listed = selectListedWorkstreams(state)

      expect(listed.map((workstream) => workstream.id)).toEqual(['ws_plain'])
      expect(selectListedWorkstreams(state)).toBe(listed)
      expect(selectActiveWorkstreams(state).map((workstream) => workstream.id)).toEqual([
        'ws_plain',
        'ws_run'
      ])
    })

    it('finds the active one-off by workspace key and host', () => {
      const run = makeWorkstream('ws_run', { oneOff: oneOff('worktree:wt-a') })
      const archived = makeWorkstream('ws_old', {
        oneOff: oneOff('worktree:wt-b'),
        archivedAt: '2026-02-01T00:00:00.000Z'
      })
      const state = makeState([makeWorkstream('ws_plain'), run, archived])

      expect(selectActiveOneOffByWorkspace(state, 'local', 'worktree:wt-a')).toBe(run)
      expect(selectActiveOneOffByWorkspace(state, 'ssh:other', 'worktree:wt-a')).toBeUndefined()
      expect(selectActiveOneOffByWorkspace(state, 'local', 'worktree:wt-b')).toBeUndefined()
      expect(selectActiveOneOffByWorkspace(state, 'local', 'worktree:wt-c')).toBeUndefined()
    })

    it('counts only decisions waiting on you in the run', () => {
      const state = makeState([
        makeWorkstream('ws_run', {
          oneOff: oneOff('worktree:wt-a'),
          decisions: [
            decision(1),
            decision(2, { state: 'waiting-on-you', settlement: null }),
            decision(3, { state: 'waiting-on-you', settlement: null })
          ]
        })
      ])

      expect(selectOneOffWaitingDecisionCount(state, 'ws_run')).toBe(2)
      expect(selectOneOffWaitingDecisionCount(state, 'missing')).toBe(0)
    })

    it('reports one-off capability from the runtime host, and always for this machine', () => {
      const status = (capabilities: string[]) =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the selector reads only `status.capabilities` from a host status.
        ({ status: { capabilities }, checkedAt: 1 }) as unknown as RuntimeEnvironmentStatus
      const state = {
        runtimeStatusByEnvironmentId: new Map([
          ['env-new', status(['workstream-one-off-runs.v1'])],
          ['env-old', status(['workstream-pipelines.v1'])]
        ])
      }

      expect(selectWorkstreamOneOffCapable(state, 'local')).toBe(true)
      expect(selectWorkstreamOneOffCapable(state, 'runtime:env-new')).toBe(true)
      expect(selectWorkstreamOneOffCapable(state, 'runtime:env-old')).toBe(false)
      expect(selectWorkstreamOneOffCapable(state, 'ssh:box')).toBe(false)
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

  describe('liaison selectors', () => {
    it('lists decisions waiting on you first, then the 20 most recently settled', () => {
      const settled = Array.from({ length: 22 }, (_, index) => decision(index + 1))
      const waiting = [
        decision(30, { state: 'waiting-on-you', settlement: null }),
        decision(25, { state: 'waiting-on-you', settlement: null })
      ]
      const awaiting = decision(40, { state: 'awaiting-liaison', settlement: null })
      const state = {
        workstreamsById: {
          'ws-1': makeWorkstream('ws-1', { decisions: [...settled, ...waiting, awaiting] })
        }
      }

      const listed = selectWorkstreamDecisions(state, 'ws-1')

      expect(listed.map((d) => d.number).slice(0, 2)).toEqual([25, 30])
      expect(listed).toHaveLength(22)
      expect(listed.slice(2).map((d) => d.number)).toEqual(
        Array.from({ length: 20 }, (_, index) => 22 - index)
      )
      expect(selectWorkstreamDecisions(state, 'ws-1')).toBe(listed)
    })

    it('counts only decisions waiting on you', () => {
      const state = {
        workstreamsById: {
          'ws-1': makeWorkstream('ws-1', {
            decisions: [
              decision(1),
              decision(2, { state: 'waiting-on-you', settlement: null }),
              decision(3, { state: 'awaiting-liaison', settlement: null })
            ]
          })
        }
      }

      expect(selectWaitingDecisionCount(state, 'ws-1')).toBe(1)
      expect(selectWaitingDecisionCount(state, 'missing')).toBe(0)
    })

    it('excludes removed standing rules', () => {
      const state = {
        workstreamsById: {
          'ws-1': makeWorkstream('ws-1', {
            rules: [rule('rule_a', null), rule('rule_b', '2026-12-03T11:00:00.000Z')]
          })
        }
      }

      expect(selectActiveRules(state, 'ws-1').map((r) => r.id)).toEqual(['rule_a'])
      expect(selectActiveRules(state, 'missing')).toEqual([])
    })

    it('reports disabled unless the workstream has the liaison switched on', () => {
      const liaison = {
        agent: 'claude',
        model: null,
        agentSessionId: 'liaison-1',
        providerSessionId: null,
        runId: 'run-1',
        state: 'stopped' as const,
        restarts: []
      }
      const state = {
        workstreamsById: {
          off: makeWorkstream('off', { liaison }),
          on: makeWorkstream('on', {
            settings: { workerCap: 4, defaultWorkerAgent: null, liaisonEnabled: true },
            liaison
          }),
          booting: makeWorkstream('booting', {
            settings: { workerCap: 4, defaultWorkerAgent: null, liaisonEnabled: true }
          })
        }
      }

      expect(selectLiaisonState(state, 'off')).toBe('disabled')
      expect(selectLiaisonState(state, 'on')).toBe('stopped')
      expect(selectLiaisonState(state, 'booting')).toBe('starting')
      expect(selectLiaisonState(state, 'missing')).toBe('disabled')
    })

    it('reads the liaison capability from the owning runtime host', () => {
      const status = (capabilities: string[]) =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the selector reads only `status.capabilities` from a host status.
        ({ status: { capabilities }, checkedAt: 1 }) as unknown as RuntimeEnvironmentStatus
      const state = {
        runtimeStatusByEnvironmentId: new Map([
          ['env-new', status(['workstream-liaison.v1'])],
          ['env-old', status(['workstreams.v1'])]
        ])
      }

      expect(selectWorkstreamLiaisonCapable(state, 'local')).toBe(true)
      expect(selectWorkstreamLiaisonCapable(state, 'runtime:env-new')).toBe(true)
      expect(selectWorkstreamLiaisonCapable(state, 'runtime:env-old')).toBe(false)
      expect(selectWorkstreamLiaisonCapable(state, 'ssh:box')).toBe(false)
    })

    it('locates a paired record by its owning environment, not the home host it serialized', () => {
      const status = (capabilities: string[]) =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the selector reads only `status.capabilities` from a host status.
        ({ status: { capabilities }, checkedAt: 1 }) as unknown as RuntimeEnvironmentStatus
      const on = { workerCap: 4, defaultWorkerAgent: null, liaisonEnabled: true }
      const state = {
        workstreamsById: {
          paired: makeWorkstream('paired', { settings: on }),
          legacy: makeWorkstream('legacy', { settings: on }),
          mine: makeWorkstream('mine', { settings: on })
        },
        workstreamOwnerEnvironmentById: { paired: 'env-new', legacy: 'env-old' },
        runtimeStatusByEnvironmentId: new Map([
          ['env-new', status(['workstream-liaison.v1'])],
          ['env-old', status(['workstreams.v1'])]
        ])
      }

      expect(selectWorkstreamHomeHostId(state, state.workstreamsById.paired)).toBe(
        'runtime:env-new'
      )
      expect(selectWorkstreamHomeHostId(state, state.workstreamsById.mine)).toBe('local')
      expect(selectWorkstreamHasDashboard(state, 'paired')).toBe(true)
      expect(selectWorkstreamHasDashboard(state, 'legacy')).toBe(false)
      expect(selectWorkstreamHasDashboard(state, 'mine')).toBe(true)
    })
  })

  describe('dashboard availability', () => {
    const status = (capabilities: string[]) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the selector reads only `status.capabilities` from a host status.
      ({ status: { capabilities }, checkedAt: 1 }) as unknown as RuntimeEnvironmentStatus

    it('is available with the liaison off on a capable host', () => {
      const state = {
        workstreamsById: { off: makeWorkstream('off') },
        runtimeStatusByEnvironmentId: new Map<string, RuntimeEnvironmentStatus>()
      }

      expect(selectWorkstreamHasDashboard(state, 'off')).toBe(true)
    })

    it('is unavailable on a host that predates the liaison, with the liaison on or off', () => {
      const on = { workerCap: 4, defaultWorkerAgent: null, liaisonEnabled: true }
      const state = {
        workstreamsById: {
          off: makeWorkstream('off'),
          on: makeWorkstream('on', { settings: on })
        },
        workstreamOwnerEnvironmentById: { off: 'env-old', on: 'env-old' },
        runtimeStatusByEnvironmentId: new Map([['env-old', status(['workstreams.v1'])]])
      }

      expect(selectWorkstreamHasDashboard(state, 'off')).toBe(false)
      expect(selectWorkstreamHasDashboard(state, 'on')).toBe(false)
    })

    it('is unavailable for an archived or missing workstream', () => {
      const state = {
        workstreamsById: {
          gone: makeWorkstream('gone', { archivedAt: '2026-02-01T00:00:00.000Z' })
        },
        runtimeStatusByEnvironmentId: new Map<string, RuntimeEnvironmentStatus>()
      }

      expect(selectWorkstreamHasDashboard(state, 'gone')).toBe(false)
      expect(selectWorkstreamHasDashboard(state, 'missing')).toBe(false)
    })
  })

  describe('selectWorkstreamQuestions', () => {
    const ORCH = 'orch-session'
    const LIAISON = 'liaison-session'
    const paneOf = (id: string) =>
      structuredAgentSessionPaneKey(structuredAgentSessionTabId(id), id)
    const ask = (askId: string, paneKey: string, status: AskStatus = 'pending'): AskCardModel => ({
      askId,
      paneKey,
      status,
      spec: null,
      partial: {}
    })
    const base = makeWorkstream('ws_a')
    const workstream = (overrides: Partial<Workstream> = {}): Workstream =>
      makeWorkstream('ws_a', {
        orchestrator: { ...base.orchestrator, agentSessionId: ORCH },
        liaison: {
          agent: 'claude',
          model: null,
          agentSessionId: LIAISON,
          providerSessionId: null,
          runId: 'run-1',
          state: 'running',
          restarts: []
        },
        ...overrides
      })

    it('counts open asks on the orchestrator and liaison panes and skips terminal ones', () => {
      const state = makeState([workstream()], {
        pendingAsksByPaneKey: {
          [paneOf(ORCH)]: [ask('a1', paneOf(ORCH)), ask('a2', paneOf(ORCH), 'answered')],
          [paneOf(LIAISON)]: [ask('a3', paneOf(LIAISON))]
        }
      })

      expect(selectWorkstreamQuestions(state, 'ws_a')).toEqual({
        decisions: 0,
        liaison: 1,
        orchestrator: 1,
        escalations: 0
      })
    })

    it('does not count an ask that backs a decision twice', () => {
      const waiting = decision(1, { state: 'waiting-on-you', settlement: null, askId: 'a1' })
      const state = makeState([workstream({ decisions: [waiting] })], {
        pendingAsksByPaneKey: { [paneOf(LIAISON)]: [ask('a1', paneOf(LIAISON))] }
      })

      expect(selectWorkstreamQuestions(state, 'ws_a')).toMatchObject({
        decisions: 1,
        liaison: 0
      })
    })

    it('does not count a decision that is batched and not yet sent', () => {
      const unsent = decision(1, {
        state: 'waiting-on-you',
        settlement: null,
        batchId: 'batch-1',
        sentAt: null
      })

      expect(
        selectWorkstreamQuestions(makeState([workstream({ decisions: [unsent] })]), 'ws_a')
      ).toMatchObject({ decisions: 0 })
    })

    it('keeps the same object while the counts hold', () => {
      const state = makeState([workstream()])
      const first = selectWorkstreamQuestions(state, 'ws_a')

      expect(selectWorkstreamQuestions({ ...state }, 'ws_a')).toBe(first)
      expect(selectWorkstreamQuestions(makeState([]), 'ws_missing')).toEqual({
        decisions: 0,
        liaison: 0,
        orchestrator: 0,
        escalations: 0
      })
    })

    it('counts a blocked orchestrator chat as one question', () => {
      const home = {
        hostId: 'local',
        workspaceKey: 'worktree:wt-a',
        folderPath: '/ws/ws_a'
      } as const
      const state = makeState(
        [workstream({ home, orchestrator: { ...base.orchestrator, agentSessionId: PANE_A } })],
        {
          agentStatusByPaneKey: { [PANE_A]: entry(PANE_A, 'tab-a', 'wt-a', 'blocked') }
        }
      )

      expect(selectWorkstreamQuestions(state, 'ws_a')).toMatchObject({
        liaison: 0,
        orchestrator: 1
      })
    })

    it('counts a blocked liaison chat as one question', () => {
      const home = {
        hostId: 'local',
        workspaceKey: 'worktree:wt-a',
        folderPath: '/ws/ws_a'
      } as const
      const state = makeState(
        [
          workstream({
            home,
            liaison: {
              agent: 'claude',
              model: null,
              agentSessionId: PANE_A,
              providerSessionId: null,
              runId: 'run-1',
              state: 'running',
              restarts: []
            }
          })
        ],
        { agentStatusByPaneKey: { [PANE_A]: entry(PANE_A, 'tab-a', 'wt-a', 'blocked') } }
      )

      expect(selectWorkstreamQuestions(state, 'ws_a')).toMatchObject({
        liaison: 1,
        orchestrator: 0
      })
    })

    it('adds orchestrator and liaison asks to the row signal count', () => {
      const withAsks = workstream()
      const state = makeState([withAsks], {
        pendingAsksByPaneKey: {
          [paneOf(ORCH)]: [ask('a1', paneOf(ORCH))],
          [paneOf(LIAISON)]: [ask('a2', paneOf(LIAISON))]
        }
      })

      expect(selectWorkstreamRowSignal(state, withAsks)).toEqual({ kind: 'needs-you', count: 2 })
    })
  })

  describe('selectWorkstreamRowSignal', () => {
    const home = { hostId: 'local', workspaceKey: 'worktree:wt-a', folderPath: '/ws/ws_a' } as const
    const waiting = (number: number) =>
      decision(number, { state: 'waiting-on-you', settlement: null })

    function liaisonRecord(
      state: 'running' | 'stopped',
      agentSessionId = 'liaison-session'
    ): NonNullable<Workstream['liaison']> {
      return {
        agent: 'claude',
        model: null,
        agentSessionId,
        providerSessionId: null,
        runId: 'run-1',
        state,
        restarts: []
      }
    }

    function withLiaison(
      state: 'running' | 'stopped',
      overrides: Partial<Workstream> = {}
    ): Workstream {
      return makeWorkstream('ws_a', {
        settings: { workerCap: 4, defaultWorkerAgent: null, liaisonEnabled: true },
        liaison: liaisonRecord(state),
        ...overrides
      })
    }

    function signalFor(workstream: Workstream, overrides: Partial<WorkstreamSessionState> = {}) {
      return selectWorkstreamRowSignal(makeState([workstream], overrides), workstream)
    }

    it('counts decisions waiting on you together with member sessions needing you', () => {
      const workstream = withLiaison('running', {
        members: [member('worktree:wt-a')],
        decisions: [waiting(1)]
      })

      const signal = signalFor(workstream, {
        pendingAsksByPaneKey: {
          [PANE_A]: [
            { askId: 'ask-1', paneKey: PANE_A, status: 'pending', spec: null, partial: {} }
          ]
        }
      })

      expect(signal).toEqual({ kind: 'needs-you', count: 2 })
    })

    it('counts waiting decisions with the liaison off', () => {
      const workstream = makeWorkstream('ws_a', { decisions: [waiting(1), waiting(2)] })

      expect(signalFor(workstream)).toEqual({ kind: 'needs-you', count: 2 })
    })

    it('puts needs-you ahead of a stopped liaison', () => {
      const workstream = withLiaison('stopped', { decisions: [waiting(1)] })

      expect(signalFor(workstream)).toEqual({ kind: 'needs-you', count: 1 })
    })

    it('flags a liaison that is on but stopped when nothing waits on you', () => {
      expect(signalFor(withLiaison('stopped'))).toEqual({ kind: 'liaison-down' })
    })

    it('does not flag a stopped liaison that is switched off', () => {
      const off = makeWorkstream('ws_a', { liaison: liaisonRecord('stopped') })

      expect(signalFor(off)).toEqual({ kind: 'idle' })
    })

    it('shows working while a member session is working', () => {
      const workstream = makeWorkstream('ws_a', { members: [member('worktree:wt-a')] })

      expect(signalFor(workstream)).toEqual({ kind: 'working' })
    })

    it('shows working while the orchestrator session is working', () => {
      const base = makeWorkstream('ws_a', { home })
      const workstream = {
        ...base,
        orchestrator: { ...base.orchestrator, agentSessionId: PANE_A }
      }

      expect(signalFor(workstream)).toEqual({ kind: 'working' })
    })

    it('shows working while the liaison session is working', () => {
      const workstream = withLiaison('running', { home })
      const working = { ...workstream, liaison: liaisonRecord('running', PANE_A) }

      expect(signalFor(working)).toEqual({ kind: 'working' })
      expect(signalFor(workstream)).toEqual({ kind: 'idle' })
    })

    it('is idle when nothing waits, fails or runs', () => {
      expect(signalFor(makeWorkstream('ws_a'))).toEqual({ kind: 'idle' })
    })

    it('hands back the same object while the signal holds', () => {
      const workstream = makeWorkstream('ws_a', { decisions: [waiting(1)] })
      const first = signalFor(workstream)

      expect(signalFor(workstream)).toBe(first)
    })
  })
})
