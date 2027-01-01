import { describe, expect, it } from 'vitest'
import type { BudgetState } from '../../packages/plugin-sdk/budget-reservations'
import type { TrajectoryEvent } from '../../packages/plugin-sdk/trajectory'
import type { AgentSessionRecord } from '../../shared/agent-session-record'
import {
  createLoopAttempt,
  type LoopAttempt,
  type LoopAttemptMeasurement,
  type LoopAttemptObservation
} from '../../shared/fork-loops/loop-attempt'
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

function loopAttempt(
  over: {
    n?: number
    startedAt?: number
    endedAt?: number
    operationIds?: string[]
    queueItemId?: string | null
    disposition?: LoopAttempt['disposition']
    observations?: LoopAttempt['verified']['observations']
    measurement?: LoopAttempt['verified']['measurement']
    delta?: LoopAttempt['verified']['delta']
  } = {}
): LoopAttempt {
  return createLoopAttempt({
    loopId: 'loop-1',
    n: over.n ?? 2,
    attempt: 1,
    scope: {
      objectiveRevision: '3',
      queueItemId: over.queueItemId ?? null,
      measureDefinition: 'suite'
    },
    input: { identity: 'suite-1', parentCheckpoint: null, restored: false, steered: false },
    claimed: { hypothesis: null, approach: null },
    verified: {
      observations: over.observations ?? [],
      measurement: over.measurement ?? null,
      delta: over.delta ?? null,
      failureSignature: null,
      treeAfter: 'tree-2',
      changedPaths: 1,
      inScope: null
    },
    activity: 'work',
    time: {
      startedAt: over.startedAt ?? T0,
      endedAt: over.endedAt ?? T0 + 60_000,
      activeMs: 1_000,
      externalWaitMs: 0
    },
    cost: { micros: null, quality: 'unavailable', operationIds: over.operationIds ?? ['op-1'] },
    disposition: over.disposition ?? 'unchanged',
    actionTaken: null,
    evidence: []
  })
}

function measureObs(
  outcome: LoopAttemptObservation['outcome'],
  reliability: LoopAttemptObservation['reliability'] = 'stable'
): LoopAttemptObservation {
  return { id: 'metric', source: 'measure', outcome, reliability, summary: null }
}

function checkObs(outcome: LoopAttemptObservation['outcome']): LoopAttemptObservation {
  return { id: 'suite', source: 'check', outcome, reliability: 'stable', summary: null }
}

function stableMeasurement(
  value: number,
  reliability: LoopAttemptMeasurement['reliability'] = 'stable',
  minimumChange = 1
): LoopAttemptMeasurement {
  return { value, unit: 'failures', reliability, better: 'down', minimumChange, target: 0 }
}

function failedCheck(
  id: string,
  offsetMs: number,
  sequence: number,
  run = 'run-1'
): TrajectoryEvent {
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
      run,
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
    type: 'check',
    check: 'suite',
    status: 'failed',
    evidence: []
  }
}

function failedBash(
  id: string,
  offsetMs: number,
  sequence: number,
  run = 'run-1'
): TrajectoryEvent {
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
      run,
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
    recordAfter?: AgentSessionRecord
    loopAfter?: StoredLoop
    attempts?: LoopAttempt[]
    attemptsSecond?: LoopAttempt[]
    grantState?: string
    revoked?: boolean
    state?: BudgetState | null
    service?: boolean
    refuse?: boolean
    referee?: boolean
  } = {}
) {
  const calls: string[] = []
  const events = over.events ?? [
    failedCheck('f1', 1_000, 1),
    failedCheck('f2', 2_000, 2),
    failedCheck('f3', 3_000, 3)
  ]
  // SAFETY: fakes carry only the fields the provider reads; the real services type the rest.
  const record = makeRecord('sess-1', 'folder:folder-1')
  // A real trace with a genuine revoked flag, compatible with the declared field:
  // every fixture trace answers the revocation question explicitly.
  const collected: CollectedTrace & { revoked: boolean } = {
    collection: 'collection-1',
    events,
    session: 'handle-1',
    coverage: { refused: 0, removed: 0, missing: 0 },
    revoked: over.revoked ?? false,
    pinEvidence: null,
    pinRevision: null,
    pinAsOfMs: null,
    pinBranch: null
  }
  const service = {
    status: async () => ({
      scopes: [
        {
          project: 'folder:folder-1',
          agent: 'claude',
          state: over.grantState ?? 'observing',
          workspaces: null,
          branches: null,
          holdouts: [],
          collections: [
            { id: 'collection-1', openedAt: '2026-12-24T10:00:00.000Z', closedAt: null }
          ]
        }
      ]
    }),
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
            },
            'op-2': {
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
  let loopReads = 0
  let attemptReads = 0
  const deps: LoopTrajectorySourceDeps = {
    traceObservation: () => (over.service === false ? undefined : service),
    recordStore: () => ({
      getRecord: () => over.recordAfter ?? record,
      listRecords: () => over.records ?? [record]
    }),
    // SAFETY: the fake catalog carries only the folders the place derivation reads.
    catalog: async () =>
      ({
        projects: [],
        folders: [{ id: 'folder-1' }, { id: 'folder-2' }],
        worktrees: []
      }) as unknown as TraceProjectCatalog,
    loopOf: () => {
      loopReads += 1
      return loopReads === 1 ? loop : (over.loopAfter ?? loop)
    },
    attemptsOf: () => {
      attemptReads += 1
      return attemptReads === 1
        ? (over.attempts ?? [loopAttempt()])
        : (over.attemptsSecond ?? over.attempts ?? [loopAttempt()])
    },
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

  it('never calls same-tool failures identical without command identity', async () => {
    const events = [
      failedBash('b1', 1_000, 1),
      failedBash('b2', 2_000, 2),
      failedBash('b3', 3_000, 3)
    ]
    expect(await harness({ events }).provider(input)).toEqual([])
  })

  it('does not manufacture a gain from disposition alone', async () => {
    const events = [
      failedCheck('f1', 1_000, 1),
      failedCheck('f2', 2_000, 2),
      failedCheck('f3', 3_000, 3)
    ]
    const attempts = [loopAttempt({ disposition: 'advanced' })]
    const findings = await harness({ events, attempts }).provider(input)
    expect(findings?.map(({ pattern }) => pattern)).toEqual(['identical-failure-retry'])
  })

  it('clears the run only on stable measured improvement', async () => {
    const events = [
      failedCheck('f1', 1_000, 1),
      failedCheck('f2', 2_000, 2),
      failedCheck('f3', 3_000, 3)
    ]
    const attempts = [
      loopAttempt({
        disposition: 'advanced',
        observations: [measureObs('failed')],
        measurement: stableMeasurement(6),
        delta: { value: -6, unit: 'failures', reliability: 'stable' }
      })
    ]
    expect(await harness({ events, attempts }).provider(input)).toEqual([])
  })

  it('clears the run on a smallest gain that the loop itself counted', async () => {
    const events = [
      failedCheck('f1', 1_000, 1),
      failedCheck('f2', 2_000, 2),
      failedCheck('f3', 3_000, 3)
    ]
    const attempts = [
      loopAttempt({
        disposition: 'advanced',
        observations: [measureObs('failed')],
        measurement: stableMeasurement(0.2, 'stable', 0.1),
        delta: { value: 0.2 - 0.3, unit: 'failures', reliability: 'stable' }
      })
    ]
    expect(await harness({ events, attempts }).provider(input)).toEqual([])
  })

  it('clears the run on a genuinely passed named check', async () => {
    const events = [
      failedCheck('f1', 1_000, 1),
      failedCheck('f2', 2_000, 2),
      failedCheck('f3', 3_000, 3)
    ]
    const attempts = [loopAttempt({ disposition: 'advanced', observations: [checkObs('passed')] })]
    expect(await harness({ events, attempts }).provider(input)).toEqual([])
  })

  it('does not clear the run without positive evidence of gain', async () => {
    const events = [
      failedCheck('f1', 1_000, 1),
      failedCheck('f2', 2_000, 2),
      failedCheck('f3', 3_000, 3)
    ]
    const flat = [
      loopAttempt({
        disposition: 'advanced',
        observations: [measureObs('passed')],
        measurement: stableMeasurement(6),
        delta: { value: 0, unit: 'failures', reliability: 'stable' }
      })
    ]
    expect(
      (await harness({ events, attempts: flat }).provider(input))?.map(({ pattern }) => pattern)
    ).toEqual(['identical-failure-retry'])
    const below = [
      loopAttempt({
        disposition: 'advanced',
        observations: [measureObs('failed')],
        measurement: stableMeasurement(6, 'stable', 5),
        delta: { value: -2, unit: 'failures', reliability: 'stable' }
      })
    ]
    expect(
      (await harness({ events, attempts: below }).provider(input))?.map(({ pattern }) => pattern)
    ).toEqual(['identical-failure-retry'])
    const constraintOnly = [
      loopAttempt({
        disposition: 'advanced',
        observations: [
          {
            id: 'guard',
            source: 'constraint',
            outcome: 'passed',
            reliability: 'stable',
            summary: null
          }
        ]
      })
    ]
    expect(
      (await harness({ events, attempts: constraintOnly }).provider(input))?.map(
        ({ pattern }) => pattern
      )
    ).toEqual(['identical-failure-retry'])
  })

  it('does not clear the run on noisy or mismatched measurement claims', async () => {
    const events = [
      failedCheck('f1', 1_000, 1),
      failedCheck('f2', 2_000, 2),
      failedCheck('f3', 3_000, 3)
    ]
    const noisy = [
      loopAttempt({
        disposition: 'advanced',
        observations: [measureObs('failed')],
        measurement: stableMeasurement(6, 'noisy'),
        delta: { value: -6, unit: 'failures', reliability: 'noisy' }
      })
    ]
    expect(
      (await harness({ events, attempts: noisy }).provider(input))?.map(({ pattern }) => pattern)
    ).toEqual(['identical-failure-retry'])
    const mismatched = [
      loopAttempt({
        disposition: 'advanced',
        observations: [measureObs('failed')],
        measurement: stableMeasurement(6),
        delta: { value: -6, unit: 'ms', reliability: 'stable' }
      })
    ]
    expect(
      (await harness({ events, attempts: mismatched }).provider(input))?.map(
        ({ pattern }) => pattern
      )
    ).toEqual(['identical-failure-retry'])
    const failedOnly = [
      loopAttempt({ disposition: 'advanced', observations: [checkObs('failed')] })
    ]
    expect(
      (await harness({ events, attempts: failedOnly }).provider(input))?.map(
        ({ pattern }) => pattern
      )
    ).toEqual(['identical-failure-retry'])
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
      failedCheck('f1', -60_000, 1),
      failedCheck('f2', -59_000, 2),
      failedCheck('f3', -58_000, 3)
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
    const { provider, calls } = harness({ recordAfter: makeRecord('sess-1', 'folder:folder-2') })
    expect(await provider(input)).toEqual([])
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
      failedCheck('f1', 120_000, 1),
      failedCheck('f2', 121_000, 2),
      failedCheck('f3', 122_000, 3)
    ]
    expect(await harness({ events: late }).provider(input)).toEqual([])
  })

  it('excludes a collection mixing project scopes', async () => {
    const events = [
      failedCheck('f1', 1_000, 1),
      {
        ...failedCheck('f2', 2_000, 2),
        scope: { ...failedCheck('x', 0, 0).scope, project: 'project-other' }
      },
      failedCheck('f3', 3_000, 3)
    ]
    expect(await harness({ events }).provider(input)).toEqual([])
  })

  it('refuses an uncapped scan instead of answering from a partial read', async () => {
    const events = Array.from({ length: 20_001 }, (_, index) =>
      failedCheck(`f${index}`, 1_000 + index, index + 1)
    )
    expect(await harness({ events }).provider(input)).toBeNull()
  })
})

describe('loop trajectoryFindings provider revalidation', () => {
  const twoAttempts = () => [
    loopAttempt({ n: 1, startedAt: T0, endedAt: T0 + 10_000, operationIds: ['op-1'] }),
    loopAttempt({ n: 2, startedAt: T0 + 20_000, endedAt: T0 + 60_000, operationIds: ['op-2'] })
  ]

  it('keeps ambiguity sticky: A then B then B never relabels the A events', async () => {
    const events = [
      failedCheck('f1', 1_000, 1),
      failedCheck('f2', 21_000, 2),
      failedCheck('f3', 22_000, 3)
    ]
    expect(await harness({ events, attempts: twoAttempts() }).provider(input)).toEqual([])
  })

  it('keeps shared session and attempt ids apart by run', async () => {
    const events = [
      failedCheck('f1', 1_000, 1, 'run-1'),
      failedCheck('f2', 21_000, 2, 'run-2'),
      failedCheck('f3', 22_000, 3, 'run-2')
    ]
    const findings = await harness({ events, attempts: twoAttempts() }).provider(input)
    expect(findings?.map(({ pattern }) => pattern)).toEqual(['identical-failure-retry'])
    expect(findings?.[0].attempts).toEqual(['1.1', '2.1'])
  })

  it('discards everything when the loop objective changed during the reads', async () => {
    // SAFETY: only the objective revision the revalidation reads matters here.
    const loopAfter = {
      id: 'loop-1',
      worktreeId: 'folder:folder-1',
      objective: { revision: 4 },
      config: { referee: { mode: 'advise' } }
    } as unknown as StoredLoop
    expect(await harness({ loopAfter }).provider(input)).toBeNull()
  })

  it('discards events when the queue item changed during the reads', async () => {
    const moved = [loopAttempt({ queueItemId: 'q-2' })]
    expect(await harness({ attemptsSecond: moved }).provider(input)).toEqual([])
  })

  it('never returns a stale first session after its grant stops mid-scan', async () => {
    expect(await harness({ grantState: 'stopped' }).provider(input)).toEqual([])
  })

  it('accepts an explicit revoked false from a newer collection shape', async () => {
    const findings = await harness({ revoked: false }).provider(input)
    expect(findings?.map(({ pattern }) => pattern)).toEqual(['identical-failure-retry'])
  })
})
