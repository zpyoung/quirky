import { describe, expect, it } from 'vitest'
import type { Decision } from '../../../shared/fork-workstreams/workstream-decision-types'
import type { Workstream } from '../../../shared/fork-workstreams/workstream-types'
import type { RuntimeEnvironmentStatus } from '../../../shared/runtime-host-status'
import {
  oneOffEffectiveHostId,
  selectActiveOneOffByWorkspace,
  selectListedWorkstreams,
  selectOneOffWaitingDecisionCount,
  selectWorkstreamOneOffCapable
} from './one-off-run-selectors'
import { selectActiveWorkstreams } from './workstream-selectors'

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

function makeState(workstreams: Workstream[]): { workstreamsById: Record<string, Workstream> } {
  return {
    workstreamsById: Object.fromEntries(
      workstreams.map((workstream) => [workstream.id, workstream])
    )
  }
}

function oneOff(
  workspaceKey: `worktree:${string}`,
  hostId = 'local'
): NonNullable<Workstream['oneOff']> {
  return {
    workspaceKey,
    hostId,
    workspaceLabel: 'branch',
    goal: 'fix it',
    startedBy: { kind: 'user' },
    startedAt: '2026-01-01T00:00:00.000Z',
    outcome: null,
    prUrl: null
  }
}

describe('one-off run selectors', () => {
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

  it('matches a remote-owned record stamped local against the desktop runtime host', () => {
    const run = makeWorkstream('ws_remote', { oneOff: oneOff('worktree:wt-a', 'local') })
    const state = {
      ...makeState([run]),
      workstreamOwnerEnvironmentById: { ws_remote: 'env-1' }
    }

    expect(selectActiveOneOffByWorkspace(state, 'runtime:env-1', 'worktree:wt-a')).toBe(run)
    expect(selectActiveOneOffByWorkspace(state, 'local', 'worktree:wt-a')).toBeUndefined()
    expect(oneOffEffectiveHostId(state, run)).toBe('runtime:env-1')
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
