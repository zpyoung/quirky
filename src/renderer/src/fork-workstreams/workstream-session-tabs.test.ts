import { describe, expect, it } from 'vitest'
import type { Workstream } from '../../../shared/fork-workstreams/workstream-types'
import type { RuntimeEnvironmentStatus } from '../../../shared/runtime-host-status'
import {
  isWorkstreamSessionTab,
  resolveHiddenActiveTabReplacementId,
  resolveVisibleActiveTab,
  selectWorkstreamSessionIds,
  type WorkstreamSessionTabsState
} from './workstream-session-tabs'

function makeWorkstream(
  id: string,
  sessions: { orchestrator?: string | null; liaison?: string | null } = {}
): Workstream {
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
      agentSessionId: sessions.orchestrator ?? null,
      providerSessionId: null,
      state: 'running',
      restarts: []
    },
    runId: `run-${id}`,
    members: [],
    todos: [],
    activity: [],
    ...(sessions.liaison
      ? {
          liaison: {
            agent: 'claude',
            model: null,
            agentSessionId: sessions.liaison,
            providerSessionId: null,
            runId: 'run-1',
            state: 'running' as const,
            restarts: []
          }
        }
      : {})
  }
}

function hostStatus(capabilities: string[]): RuntimeEnvironmentStatus {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the selector reads only `status.capabilities` from a host status.
  return { status: { capabilities }, checkedAt: 1 } as unknown as RuntimeEnvironmentStatus
}

function stateOf(
  workstreams: Workstream[],
  overrides: Partial<WorkstreamSessionTabsState> = {}
): WorkstreamSessionTabsState {
  return {
    workstreamsById: Object.fromEntries(
      workstreams.map((workstream) => [workstream.id, workstream])
    ),
    runtimeStatusByEnvironmentId: new Map<string, RuntimeEnvironmentStatus>(),
    ...overrides
  }
}

describe('selectWorkstreamSessionIds', () => {
  it('collects the orchestrator and liaison sessions of every workstream on this machine', () => {
    const state = stateOf([
      makeWorkstream('ws_a', { orchestrator: 'orch-a', liaison: 'liaison-a' }),
      makeWorkstream('ws_b', { orchestrator: 'orch-b' })
    ])

    expect(selectWorkstreamSessionIds(state)).toEqual(new Set(['orch-a', 'liaison-a', 'orch-b']))
  })

  it('skips sessions that have not started', () => {
    expect(selectWorkstreamSessionIds(stateOf([makeWorkstream('ws_a')]))).toEqual(new Set())
  })

  it('hides nothing for a workstream whose host does not advertise the liaison', () => {
    const state = stateOf(
      [
        makeWorkstream('paired_new', { orchestrator: 'orch-new', liaison: 'liaison-new' }),
        makeWorkstream('paired_old', { orchestrator: 'orch-old', liaison: 'liaison-old' }),
        makeWorkstream('mine', { orchestrator: 'orch-mine' })
      ],
      {
        workstreamOwnerEnvironmentById: { paired_new: 'env-new', paired_old: 'env-old' },
        runtimeStatusByEnvironmentId: new Map([
          ['env-new', hostStatus(['workstream-liaison.v1'])],
          ['env-old', hostStatus(['workstreams.v1'])]
        ])
      }
    )

    expect(selectWorkstreamSessionIds(state)).toEqual(
      new Set(['orch-new', 'liaison-new', 'orch-mine'])
    )
  })

  it('returns the same Set while the workstreams and host statuses are unchanged', () => {
    const state = stateOf([makeWorkstream('ws_a', { orchestrator: 'orch-a' })])
    const first = selectWorkstreamSessionIds(state)

    expect(selectWorkstreamSessionIds({ ...state })).toBe(first)
  })

  it('keeps the same Set when the workstreams change but the sessions do not', () => {
    const first = selectWorkstreamSessionIds(
      stateOf([makeWorkstream('ws_a', { orchestrator: 'orch-a' })])
    )
    const renamed = { ...makeWorkstream('ws_a', { orchestrator: 'orch-a' }), name: 'renamed' }

    expect(selectWorkstreamSessionIds(stateOf([renamed]))).toBe(first)
  })

  it('builds a new Set when a restart replaces a session', () => {
    const first = selectWorkstreamSessionIds(
      stateOf([makeWorkstream('ws_a', { orchestrator: 'orch-a' })])
    )

    const next = selectWorkstreamSessionIds(
      stateOf([makeWorkstream('ws_a', { orchestrator: 'orch-a2' })])
    )

    expect(next).not.toBe(first)
    expect(next).toEqual(new Set(['orch-a2']))
  })

  it('picks up a host that starts advertising the liaison', () => {
    const workstreams = [makeWorkstream('paired', { orchestrator: 'orch-p' })]
    const owners = { paired: 'env-1' }
    const before = stateOf(workstreams, {
      workstreamOwnerEnvironmentById: owners,
      runtimeStatusByEnvironmentId: new Map([['env-1', hostStatus([])]])
    })
    expect(selectWorkstreamSessionIds(before)).toEqual(new Set())

    const after = {
      ...before,
      runtimeStatusByEnvironmentId: new Map([['env-1', hostStatus(['workstream-liaison.v1'])]])
    }

    expect(selectWorkstreamSessionIds(after)).toEqual(new Set(['orch-p']))
  })

  it('reads an empty store that never mounted the workstreams slice', () => {
    expect(selectWorkstreamSessionIds({ runtimeStatusByEnvironmentId: new Map() })).toEqual(
      new Set()
    )
  })
})

describe('isWorkstreamSessionTab', () => {
  const ids = new Set(['orch-a'])

  it('matches an agent-session tab bound to a workstream session', () => {
    expect(isWorkstreamSessionTab({ contentType: 'agent-session', entityId: 'orch-a' }, ids)).toBe(
      true
    )
  })

  it('leaves other chats and other content types alone', () => {
    expect(isWorkstreamSessionTab({ contentType: 'agent-session', entityId: 'mine' }, ids)).toBe(
      false
    )
    expect(isWorkstreamSessionTab({ contentType: 'terminal', entityId: 'orch-a' }, ids)).toBe(false)
  })
})

describe('resolveVisibleActiveTab', () => {
  const hidden = new Set(['orch-a'])
  const tabs = new Map([
    ['t-term', { contentType: 'terminal' as const, entityId: 'term-1' }],
    ['t-orch', { contentType: 'agent-session' as const, entityId: 'orch-a' }],
    ['t-file', { contentType: 'editor' as const, entityId: 'file-1' }],
    ['t-chat', { contentType: 'agent-session' as const, entityId: 'mine' }]
  ])
  const order = ['t-term', 't-orch', 't-file', 't-chat']

  function resolve(activeTabId: string | null, workstreamSessionIds = hidden) {
    return resolveVisibleActiveTab({
      tabOrder: order,
      tabById: tabs,
      activeTabId,
      workstreamSessionIds
    })
  }

  it('keeps a visible active tab', () => {
    expect(resolve('t-file')).toBe(tabs.get('t-file'))
  })

  it('moves a hidden active tab to the next visible tab', () => {
    expect(resolve('t-orch')).toBe(tabs.get('t-file'))
  })

  it('falls back to the previous visible tab when none follows', () => {
    const lastHidden = new Set(['orch-a', 'mine'])

    expect(resolve('t-chat', lastHidden)).toBe(tabs.get('t-file'))
  })

  it('is empty when only hidden tabs remain', () => {
    const everything = new Set(['orch-a', 'mine'])
    const onlyChats = new Map([
      ['t-orch', tabs.get('t-orch')!],
      ['t-chat', tabs.get('t-chat')!]
    ])

    expect(
      resolveVisibleActiveTab({
        tabOrder: ['t-orch', 't-chat'],
        tabById: onlyChats,
        activeTabId: 't-orch',
        workstreamSessionIds: everything
      })
    ).toBeNull()
  })

  it('is empty without an active tab', () => {
    expect(resolve(null)).toBeNull()
    expect(resolve('missing')).toBeNull()
  })
})

describe('resolveHiddenActiveTabReplacementId', () => {
  const hidden = new Set(['orch-a'])
  const tabs = new Map([
    ['t-orch', { id: 't-orch', contentType: 'agent-session' as const, entityId: 'orch-a' }],
    ['t-file', { id: 't-file', contentType: 'editor' as const, entityId: 'file-1' }],
    ['t-term', { id: 't-term', contentType: 'terminal' as const, entityId: 'term-1' }]
  ])
  const tabOrder = ['t-term', 't-orch', 't-file']

  function replacementFor(activeTabId: string | null, tabById = tabs) {
    return resolveHiddenActiveTabReplacementId({
      tabOrder,
      tabById,
      activeTabId,
      workstreamSessionIds: hidden
    })
  }

  it('names the next visible tab when the active tab is hidden', () => {
    expect(replacementFor('t-orch')).toBe('t-file')
  })

  it('is empty while the active tab is visible', () => {
    expect(replacementFor('t-term')).toBeNull()
  })

  it('is empty without an active tab', () => {
    expect(replacementFor(null)).toBeNull()
    expect(replacementFor('missing')).toBeNull()
  })

  it('is empty when only hidden tabs remain', () => {
    expect(replacementFor('t-orch', new Map([['t-orch', tabs.get('t-orch')!]]))).toBeNull()
  })
})
