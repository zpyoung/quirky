import { describe, expect, it } from 'vitest'
import type { BudgetState } from '../../packages/plugin-sdk/budget-reservations'
import type { TrajectoryEvent } from '../../packages/plugin-sdk/trajectory'
import type { AgentSessionRecord } from '../../shared/agent-session-record'
import { createLoopAttempt, type LoopAttempt } from '../../shared/fork-loops/loop-attempt'
import type { CollectedTrace } from '../trace-observation/collected-trace-events'
import type { TraceProjectCatalog } from '../trace-observation/trace-session-scope'
import type { TraceObservationService } from '../trace-observation/trace-observation-service'
import type { StoredLoop } from './loop-database'
import {
  createLoopTrajectoryFindings,
  type LoopTrajectorySourceDeps
} from './loop-trajectory-source'

const T0 = Date.UTC(2026, 11, 24, 10, 0, 0)
const SNAPSHOT = { id: 'tree-a', digest: 'a'.repeat(64) }

function loopAttempt(): LoopAttempt {
  return createLoopAttempt({
    loopId: 'loop-1',
    n: 2,
    attempt: 1,
    scope: { objectiveRevision: '3', queueItemId: null, measureDefinition: 'suite' },
    input: { identity: 'suite-1', parentCheckpoint: null, restored: false, steered: false },
    claimed: { hypothesis: null, approach: null },
    verified: {
      observations: [],
      measurement: null,
      delta: null,
      failureSignature: null,
      treeAfter: 'tree-2',
      changedPaths: 1,
      inScope: null
    },
    activity: 'work',
    time: { startedAt: T0, endedAt: T0 + 60_000, activeMs: 1_000, externalWaitMs: 0 },
    cost: { micros: null, quality: 'unavailable', operationIds: ['op-1'] },
    disposition: 'unchanged',
    actionTaken: null,
    evidence: []
  })
}

function failedTool(id: string, offsetMs: number, sequence: number): TrajectoryEvent {
  return {
    version: 1,
    id,
    revision: 1,
    source: { id: 'journal', epoch: 'epoch-1', sequence },
    observedAt: new Date(T0 + offsetMs).toISOString(),
    scope: {
      project: 'project-1',
      host: 'local',
      objectiveRevision: { unknown: 'not_reported' },
      session: 'handle-1',
      run: 'run-1',
      attempt: 'traj-attempt',
      branch: null,
      turn: 'turn-1'
    },
    actor: { kind: 'agent', id: 'main' },
    span: `span-${id}`,
    parentSpan: null,
    provenance: { producer: 'peer', producerVersion: '1.0.0', basis: 'observed' },
    snapshot: SNAPSHOT,
    coverage: { status: 'complete', missing: [] },
    type: 'tool',
    phase: 'ended',
    call: `call-${id}`,
    name: 'Bash',
    outcome: 'failure',
    durationMs: 10
  }
}

function makeRecord(sessionId: string, workspaceId: string): AgentSessionRecord {
  // SAFETY: the fake carries only the fields the provider reads; the real store types the rest.
  return {
    sessionId,
    provider: 'claude',
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId,
      workspaceKind: workspaceId.startsWith('folder:') ? 'folder' : 'worktree'
    },
    providerHandleChain: [{ handle: { nativeId: 'native-1', agent: 'claude', transport: 'stdio' } }]
  } as unknown as AgentSessionRecord
}

function harness(
  over: {
    events?: TrajectoryEvent[]
    records?: AgentSessionRecord[]
    recordsSecond?: AgentSessionRecord[]
    revoked?: boolean
    state?: BudgetState | null
    service?: boolean
    refuse?: boolean
    referee?: boolean
  } = {}
) {
  const calls: string[] = []
  const events = over.events ?? [
    failedTool('f1', 1_000, 1),
    failedTool('f2', 2_000, 2),
    failedTool('f3', 3_000, 3)
  ]
  // SAFETY: fakes carry only the fields the provider reads; the real services type the rest.
  const record = makeRecord('sess-1', 'folder:folder-1')
  const collected: CollectedTrace = {
    collection: 'collection-1',
    events,
    session: 'handle-1',
    ...(over.revoked ? { revoked: true } : {}),
    // SAFETY: the provider reads only collection events and session from a collected trace.
    coverage: {}
  } as unknown as CollectedTrace
  const service = {
    collectedOfChat: async (caller: { sessionId: string }) => {
      calls.push(caller.sessionId)
      if (over.refuse) {
        throw new Error('grant revoked')
      }
      return collected
    }
  } as unknown as TraceObservationService
  const state =
    over.state === undefined
      ? ({
          version: 1,
          allowances: {},
          operations: {
            'op-1': {
              readings: {
                'claude:native-1': { costMicros: 1, quality: 'reported', final: true, based: true }
              }
            }
          },
          sources: {},
          grants: []
        } as unknown as BudgetState)
      : over.state
  const loop = {
    id: 'loop-1',
    worktreeId: 'folder:folder-1',
    objective: { revision: 3 },
    config: over.referee === false ? {} : { referee: { mode: 'advise' } }
  } as unknown as StoredLoop
  let reads = 0
  const deps: LoopTrajectorySourceDeps = {
    traceObservation: () => (over.service === false ? undefined : service),
    recordStore: () => ({
      getRecord: () => null,
      listRecords: () => {
        reads += 1
        return reads === 1
          ? (over.records ?? [record])
          : (over.recordsSecond ?? over.records ?? [record])
      }
    }),
    // SAFETY: the fake catalog carries only the folders the place derivation reads.
    catalog: async () =>
      ({
        projects: [],
        folders: [{ id: 'folder-1' }, { id: 'folder-2' }],
        worktrees: []
      }) as unknown as TraceProjectCatalog,
    loopOf: () => loop,
    attemptsOf: () => [loopAttempt()],
    budgetStateOf: () => state
  }
  return { provider: createLoopTrajectoryFindings(deps), calls }
}

const input = { loopId: 'loop-1', objectiveRevision: '3', queueItemId: null }

describe('loop trajectoryFindings provider', () => {
  it('derives findings for the loop attempt that proved the session', async () => {
    const { provider, calls } = harness()
    const findings = await provider(input)
    expect(calls).toEqual(['sess-1'])
    expect(findings?.map(({ pattern }) => pattern)).toEqual(['identical-failure-retry'])
    expect(findings?.[0].attempts).toEqual(['2.1'])
  })

  it('answers unavailable for a mismatched objective without touching the trace service', async () => {
    const { provider, calls } = harness()
    expect(await provider({ ...input, objectiveRevision: '99' })).toBeNull()
    expect(calls).toEqual([])
  })

  it('answers unavailable without a ledger, a matching record, a service, or a live grant', async () => {
    expect(await harness({ state: null }).provider(input)).toBeNull()
    expect(await harness({ records: [] }).provider(input)).toBeNull()
    expect(await harness({ service: false }).provider(input)).toBeNull()
    expect(await harness({ refuse: true }).provider(input)).toBeNull()
  })

  it('leaves events outside every recorded attempt window unmapped', async () => {
    const early = [
      failedTool('f1', -60_000, 1),
      failedTool('f2', -59_000, 2),
      failedTool('f3', -58_000, 3)
    ]
    expect(await harness({ events: early }).provider(input)).toEqual([])
  })
})

describe('loop trajectoryFindings provider integrity', () => {
  it('resolves a duplicate native id only inside the proved workspace', async () => {
    const foreign = makeRecord('sess-other', 'folder:folder-2')
    const own = makeRecord('sess-1', 'folder:folder-1')
    const { provider, calls } = harness({ records: [foreign, own] })
    const findings = await provider(input)
    expect(calls).toEqual(['sess-1'])
    expect(findings?.[0].attempts).toEqual(['2.1'])
  })

  it('declines an ambiguous handle claimed twice in the loop workspace', async () => {
    const records = [
      makeRecord('sess-1', 'folder:folder-1'),
      makeRecord('sess-2', 'folder:folder-1')
    ]
    const { provider, calls } = harness({ records })
    expect(await provider(input)).toBeNull()
    expect(calls).toEqual([])
  })

  it('declines a denied project session in another workspace without reading it', async () => {
    const { provider, calls } = harness({ records: [makeRecord('sess-x', 'folder:folder-2')] })
    expect(await provider(input)).toBeNull()
    expect(calls).toEqual([])
  })

  it('discards reads whose record was replaced before revalidation', async () => {
    const { provider, calls } = harness({ recordsSecond: [] })
    expect(await provider(input)).toBeNull()
    expect(calls).toEqual(['sess-1'])
  })

  it('treats a revoked collection as unavailable, never as evidence', async () => {
    expect(await harness({ revoked: true }).provider(input)).toBeNull()
  })

  it('stays off without referee advice opted in for the loop', async () => {
    const { provider, calls } = harness({ referee: false })
    expect(await provider(input)).toBeNull()
    expect(calls).toEqual([])
  })

  it('excludes later events from a reused session outside the recorded window', async () => {
    const late = [
      failedTool('f1', 120_000, 1),
      failedTool('f2', 121_000, 2),
      failedTool('f3', 122_000, 3)
    ]
    expect(await harness({ events: late }).provider(input)).toEqual([])
  })

  it('excludes a collection mixing project scopes', async () => {
    const events = [
      failedTool('f1', 1_000, 1),
      {
        ...failedTool('f2', 2_000, 2),
        scope: { ...failedTool('x', 0, 0).scope, project: 'project-other' }
      },
      failedTool('f3', 3_000, 3)
    ]
    expect(await harness({ events }).provider(input)).toEqual([])
  })

  it('refuses an uncapped scan instead of answering from a partial read', async () => {
    const events = Array.from({ length: 20_001 }, (_, index) =>
      failedTool(`f${index}`, 1_000 + index, index + 1)
    )
    expect(await harness({ events }).provider(input)).toBeNull()
  })
})
