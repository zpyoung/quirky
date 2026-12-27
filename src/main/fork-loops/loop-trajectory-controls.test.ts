// FAB-85 acceptance at the public Loop boundary: granted trajectory evidence joins the
// scoped loop attempt, its independent check and the referee through loopProgressInput.
// Among a shrinking failure set, a noisy performance objective, a healthy maintenance
// wait and an alternating no-gain approach, only the last qualifies as a stall.
import { afterEach, describe, expect, it } from 'vitest'
import { assessProgress } from '../../packages/plugin-sdk/referee'
import type { BudgetState } from '../../packages/plugin-sdk/budget-reservations'
import type { TrajectoryEvent } from '../../packages/plugin-sdk/trajectory'
import type { AgentSessionRecord } from '../../shared/agent-session-record'
import {
  improveObjective,
  maintainObjective,
  makeExplanation
} from '../../shared/fork-loops/adaptive-loop.test-fixture'
import {
  ObjectiveRevisionSchema,
  type AdaptiveLoopConfig
} from '../../shared/fork-loops/adaptive-objective'
import type { LoopObservation } from '../../shared/fork-loops/adaptive-observation'
import {
  createLoopAttempt,
  type LoopAttempt,
  type LoopAttemptMeasurement,
  type LoopAttemptObservation
} from '../../shared/fork-loops/loop-attempt'
import type { DecideNextInput, LoopAction } from '../../shared/fork-loops/loop-decision-rules'
import {
  HoldSignalsSchema,
  IterationRecordSchema,
  LoopRuntimeStateSchema,
  type IterationRecord
} from '../../shared/fork-loops/loop-types'
import type { CollectedTrace } from '../trace-observation/collected-trace-events'
import type { TraceProjectCatalog } from '../trace-observation/trace-session-scope'
import type { TraceObservationService } from '../trace-observation/trace-observation-service'
import type { StoredLoop } from './loop-database'
import { closeHarnessDatabases, createHarness, FAIL } from './loop-driver.test-support'
import { loopProgressInput } from './loop-progress-input'
import { LoopReferee } from './loop-referee'
import {
  createLoopTrajectoryFindings,
  type LoopTrajectorySourceDeps
} from './loop-trajectory-source'

const T0 = Date.UTC(2026, 11, 24, 10, 0, 0)
const SNAPSHOT = { id: 'tree-a', digest: 'a'.repeat(64) }
const FILE_A = 'a'.repeat(64)
const FILE_B = 'b'.repeat(64)
const SCOPE = 'loop'

const shrinking = {
  kind: 'improve',
  metric: { command: 'node failures.mjs', timeoutSeconds: 60, unit: 'failures' },
  direction: 'decrease',
  minimumChange: 1,
  target: 0
} as const satisfies AdaptiveLoopConfig['objective']

function trajEvent(
  id: string,
  body: Record<string, unknown>,
  offsetMs: number,
  sequence: number
): TrajectoryEvent {
  const window = Math.floor(offsetMs / 60_000)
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
      attempt: `traj-attempt-${window}`,
      branch: null,
      turn: `turn-${window}`
    },
    actor: { kind: 'agent', id: 'main' },
    span: `span-${id}`,
    parentSpan: null,
    provenance: { producer: 'peer', producerVersion: '1.0.0', basis: 'observed' },
    snapshot: SNAPSHOT,
    coverage: { status: 'complete', missing: [] },
    ...body
    // SAFETY: builders assemble validator-shaped bodies; the bridge re-validates every event.
  } as unknown as TrajectoryEvent
}

const checkFail = (id: string, offsetMs: number, sequence: number) =>
  trajEvent(
    id,
    { type: 'check', check: 'suite', status: 'failed', evidence: [] },
    offsetMs,
    sequence
  )

const bashFail = (id: string, offsetMs: number, sequence: number) =>
  trajEvent(
    id,
    {
      type: 'tool',
      phase: 'ended',
      call: `call-${id}`,
      name: 'Bash',
      outcome: 'failure',
      durationMs: 10
    },
    offsetMs,
    sequence
  )

const editFile = (id: string, file: string, offsetMs: number, sequence: number) =>
  trajEvent(
    id,
    { type: 'edit', file, change: 'modified', addedLines: 1, removedLines: 0 },
    offsetMs,
    sequence
  )

function loopAttempt(
  n: number,
  over: {
    disposition?: LoopAttempt['disposition']
    activity?: LoopAttempt['activity']
    queueItemId?: string | null
    value?: number
    observations?: LoopAttempt['verified']['observations']
    measurement?: LoopAttempt['verified']['measurement']
    delta?: LoopAttempt['verified']['delta']
  } = {}
): LoopAttempt {
  return createLoopAttempt({
    loopId: 'loop-1',
    n,
    attempt: 1,
    scope: {
      objectiveRevision: '1',
      queueItemId: over.queueItemId ?? null,
      measureDefinition: 'metric'
    },
    input: { identity: `tree-${n}`, parentCheckpoint: null, restored: false, steered: false },
    claimed: { hypothesis: null, approach: null },
    verified: {
      observations: over.observations ?? [],
      measurement:
        over.measurement === undefined
          ? {
              value: over.value ?? 100,
              unit: 'failures',
              reliability: 'stable',
              better: 'down',
              minimumChange: 1,
              target: 0
            }
          : over.measurement,
      delta: over.delta ?? null,
      failureSignature: null,
      treeAfter: `tree-${n}`,
      changedPaths: 1,
      inScope: null
    },
    activity: over.activity ?? 'work',
    time: {
      startedAt: T0 + (n - 1) * 60_000,
      endedAt: T0 + (n - 1) * 60_000 + 30_000,
      activeMs: 1_000,
      externalWaitMs: 0
    },
    cost: { micros: null, quality: 'unavailable', operationIds: [`op-${n}`] },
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

function noisyMeasurement(value: number): LoopAttemptMeasurement {
  return {
    value,
    unit: 'failures',
    reliability: 'noisy',
    better: 'down',
    minimumChange: 1,
    target: 0
  }
}

function readings(n: number, values: number[], scope: string): LoopObservation[] {
  return values.map((value, index) => ({
    seq: n * 10 + index + 1,
    round: n * 10 + index + 1,
    at: T0 + (n - 1) * 60_000 + 40_000,
    iteration: { n, attempt: 1 },
    scope,
    objectiveRevision: 1,
    signalId: 'metric',
    source: { kind: 'metric', subject: 'metric' },
    input: `tree-${n}`,
    value: { kind: 'reading', value, unit: 'failures' },
    reliability: 'deterministic',
    evidence: [],
    outputTail: null
  }))
}

function iteration(n: number, scope: string): IterationRecord {
  return IterationRecordSchema.parse({
    n,
    attempt: 1,
    startedAt: T0 + (n - 1) * 60_000,
    endedAt: T0 + (n - 1) * 60_000 + 30_000,
    endReason: 'settled',
    check: FAIL,
    evaluator: null,
    diff: null,
    treeBefore: null,
    treeAfter: `tree-${n}`,
    costUsd: null,
    markers: [],
    protectedPathHits: [],
    checkpointCommit: null,
    queueClaim: scope === SCOPE ? null : scope
  })
}

function decidedFor(over: {
  objective: AdaptiveLoopConfig['objective']
  scope: string
  counts: number[][]
  firstN?: number
}) {
  const firstN = over.firstN ?? 1
  const ns = over.counts.map((_entry, index) => firstN + index)
  const adaptive: AdaptiveLoopConfig = {
    version: 1,
    evidenceScope: over.scope === SCOPE ? 'loop' : 'queue-item',
    objective: over.objective
  }
  const harness = createHarness({
    paid: true,
    workspace: 'folder',
    loop: { worktreeId: 'folder:folder-1', workspaceKind: 'folder' },
    config: { adaptive, referee: { version: 1, mode: 'advise' } }
  })
  const loop = harness.row()
  const context = {
    objective: ObjectiveRevisionSchema.parse({ revision: 1, since: { metric: 1 } }),
    observations: ns.flatMap((n, index) => readings(n, over.counts[index] ?? [], over.scope)),
    currentInput: `tree-${ns.at(-1)}`,
    attemptsSince: 0,
    reviewedHitsThrough: 0
  }
  const input: DecideNextInput & Required<Pick<DecideNextInput, 'adaptive'>> = {
    loop: loop.config,
    state: LoopRuntimeStateSchema.parse({
      state: 'running',
      iterationsCompleted: ns.length,
      activeMs: loop.activeMs,
      costUsd: null,
      consecutiveCrashesThisIteration: 0,
      maxIterationsGranted: null,
      lastIterationEndedAt: T0,
      nextWallClockTickAt: null
    }),
    history: ns.map((n) => iteration(n, over.scope)),
    latest: null,
    now: T0 + 10 * 60_000,
    hold: HoldSignalsSchema.parse({
      userPaused: false,
      stopRequested: null,
      awaitingApproval: false,
      connection: 'live',
      userTyping: false
    }),
    adaptive: context
  }
  const action: LoopAction = {
    kind: 'start-iteration',
    freshSession: false,
    promptSource: 'repeat'
  }
  return {
    harness,
    loop,
    input,
    action,
    explanation: makeExplanation({ scope: over.scope }),
    mayChangeCourse: true
  }
}

function trajectoryHarness(over: {
  events: TrajectoryEvent[]
  attempts: LoopAttempt[]
  loop: StoredLoop
  enabled?: boolean
}) {
  const calls: string[] = []
  // SAFETY: fakes carry only the fields the provider reads; the real services type the rest.
  const record = {
    sessionId: 'sess-1',
    provider: 'claude',
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'folder:folder-1',
      workspaceKind: 'folder'
    },
    providerHandleChain: [{ handle: { nativeId: 'native-1', agent: 'claude', transport: 'stdio' } }]
  } as unknown as AgentSessionRecord
  const collected: CollectedTrace & { revoked: boolean } = {
    collection: 'collection-1',
    events: over.events,
    session: 'handle-1',
    coverage: { refused: 0, removed: 0, missing: 0 },
    revoked: false,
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
          state: 'observing',
          workspaces: null,
          branches: null,
          holdouts: [],
          collections: [{ id: 'collection-1', openedAt: T0, closedAt: null }]
        }
      ]
    }),
    collectedOfChat: async (caller: { sessionId: string }) => {
      calls.push(caller.sessionId)
      return collected
    }
  } as unknown as TraceObservationService
  const operations: Record<string, unknown> = {}
  for (let n = 1; n <= 9; n += 1) {
    operations[`op-${n}`] = {
      readings: {
        'claude:native-1': { costMicros: 1, quality: 'reported', final: true, based: true }
      }
    }
  }
  const state = {
    version: 1,
    allowances: {},
    operations,
    sources: {},
    grants: []
  } as unknown as BudgetState
  const deps: LoopTrajectorySourceDeps = {
    traceObservation: () => (over.enabled === false ? undefined : service),
    recordStore: () => ({
      getRecord: () => record,
      listRecords: () => [record]
    }),
    catalog: async () =>
      ({
        projects: [],
        folders: [{ id: 'folder-1' }],
        worktrees: []
      }) as unknown as TraceProjectCatalog,
    loopOf: () => over.loop,
    attemptsOf: () => over.attempts,
    budgetStateOf: () => state
  }
  return { provider: createLoopTrajectoryFindings(deps), calls }
}

async function assess(
  decided: ReturnType<typeof decidedFor>,
  provider: ReturnType<typeof createLoopTrajectoryFindings> | undefined
) {
  const input = await loopProgressInput(
    {
      loop: decided.loop,
      input: decided.input,
      action: decided.action,
      explanation: decided.explanation,
      mayChangeCourse: decided.mayChangeCourse
    },
    [],
    { attempts: decided.harness.deps.attempts, trajectoryFindings: provider }
  )
  return { input, recommendation: input ? assessProgress(input) : null }
}

describe('trajectory evidence at the loop boundary', () => {
  afterEach(() => closeHarnessDatabases())
  it('does not stall a shrinking failure set', async () => {
    const attempts = [
      loopAttempt(1, { disposition: 'unchanged', value: 12, observations: [measureObs('failed')] }),
      loopAttempt(2, {
        disposition: 'advanced',
        value: 6,
        observations: [measureObs('failed')],
        delta: { value: -6, unit: 'failures', reliability: 'stable' }
      }),
      loopAttempt(3, {
        disposition: 'advanced',
        value: 2,
        observations: [measureObs('failed')],
        delta: { value: -4, unit: 'failures', reliability: 'stable' }
      }),
      loopAttempt(4, {
        disposition: 'advanced',
        value: 1,
        observations: [measureObs('failed')],
        delta: { value: -1, unit: 'failures', reliability: 'stable' }
      })
    ]
    const decided = decidedFor({
      objective: shrinking,
      scope: SCOPE,
      counts: [
        [12, 12],
        [6, 6],
        [2, 2],
        [1, 1]
      ]
    })
    const events = attempts.flatMap((attempt, index) => [
      bashFail(`b${attempt.n}a`, index * 60_000 + 5_000, index * 3 + 1),
      bashFail(`b${attempt.n}b`, index * 60_000 + 6_000, index * 3 + 2),
      checkFail(`c${attempt.n}`, index * 60_000 + 7_000, index * 3 + 3)
    ])
    const { provider } = trajectoryHarness({ events, attempts, loop: decided.loop })
    const { input, recommendation } = await assess(decided, provider)
    expect(input?.signals ?? []).toEqual([])
    expect(recommendation?.action).toBe('continue')
    expect(recommendation?.reason).toBe('making_gains')
    const twinAttempts = [12, 6, 2, 1].map((value, index) =>
      loopAttempt(index + 1, { value, observations: [measureObs('failed')] })
    )
    const twin = trajectoryHarness({ events, attempts: twinAttempts, loop: decided.loop })
    const twinFindings = await twin.provider({
      loopId: 'loop-1',
      objectiveRevision: '1',
      queueItemId: null
    })
    expect(twinFindings?.map(({ pattern }) => pattern)).toContain('identical-failure-retry')
  })

  it('does not stall a noisy performance objective', async () => {
    const attempts = [100, 140, 90, 150].map((value, index) =>
      loopAttempt(index + 1, {
        disposition: 'unverified',
        value,
        observations: [measureObs('unknown', 'noisy')],
        measurement: noisyMeasurement(value)
      })
    )
    const decided = decidedFor({
      objective: improveObjective,
      scope: SCOPE,
      counts: [[100], [140], [90], [150]]
    })
    const events = [
      checkFail('c1', 5_000, 1),
      editFile('e2', FILE_A, 65_000, 2),
      checkFail('c2', 66_000, 3),
      editFile('e3', FILE_B, 125_000, 4),
      checkFail('c3', 126_000, 5),
      editFile('e4', FILE_A, 185_000, 6),
      checkFail('c4', 186_000, 7)
    ]
    const { provider } = trajectoryHarness({ events, attempts, loop: decided.loop })
    const { input, recommendation } = await assess(decided, provider)
    expect(recommendation?.action).toBe('continue')
    expect(recommendation?.reason).toBe('insufficient_data')
    expect((input?.signals ?? []).some((signal) => signal.pattern === 'alternation')).toBe(true)
    expect((input?.signals ?? []).every((signal) => 0.6 > signal.confidence)).toBe(true)
  })

  it('does not stall a healthy maintenance wait', async () => {
    const attempts = [1, 2, 3].map((n) =>
      loopAttempt(n, { activity: 'healthy', observations: [checkObs('passed')], measurement: null })
    )
    const decided = decidedFor({
      objective: maintainObjective,
      scope: SCOPE,
      counts: [
        [100, 100],
        [100, 100],
        [100, 100]
      ]
    })
    const events = [
      bashFail('b1', 5_000, 1),
      editFile('e1', FILE_A, 6_000, 2),
      bashFail('b2', 65_000, 3),
      editFile('e2', FILE_B, 66_000, 4),
      bashFail('b3', 125_000, 5),
      editFile('e3', FILE_A, 126_000, 6)
    ]
    const { provider } = trajectoryHarness({ events, attempts, loop: decided.loop })
    const { input, recommendation } = await assess(decided, provider)
    expect(input?.signals ?? []).toEqual([])
    expect(recommendation?.action).toBe('continue')
    expect(recommendation?.reason).toBe('insufficient_data')
    const twinAttempts = [1, 2, 3].map((n) =>
      loopAttempt(n, { observations: [checkObs('passed')], measurement: null })
    )
    const twin = trajectoryHarness({ events, attempts: twinAttempts, loop: decided.loop })
    const twinFindings = await twin.provider({
      loopId: 'loop-1',
      objectiveRevision: '1',
      queueItemId: null
    })
    expect(twinFindings?.map(({ pattern }) => pattern)).toContain('alternation')
  })

  it('qualifies only the alternating no-gain approach as a stall', async () => {
    const attempts = [1, 2, 3, 4].map((n) =>
      loopAttempt(n, {
        value: 100,
        observations: [measureObs('passed')],
        delta: n === 1 ? null : { value: 0, unit: 'failures', reliability: 'stable' }
      })
    )
    const decided = decidedFor({
      objective: improveObjective,
      scope: SCOPE,
      counts: [
        [100, 100],
        [100, 100],
        [100, 100],
        [100, 100]
      ]
    })
    const base = [
      editFile('e2', FILE_A, 65_000, 2),
      editFile('e3', FILE_B, 125_000, 4),
      editFile('e4', FILE_A, 185_000, 6)
    ]
    const events = [...base, ...base].toReversed()
    const { provider } = trajectoryHarness({ events, attempts, loop: decided.loop })
    const { input, recommendation } = await assess(decided, provider)
    const signal = (input?.signals ?? []).find((entry) => entry.pattern === 'alternation')
    expect(signal?.attempts).toEqual(['2.1', '3.1', '4.1'])
    expect(signal?.evidence).toHaveLength(3)
    expect(signal?.confidence).toBeGreaterThanOrEqual(0.6)
    expect(recommendation?.action).toBe('reset')
    expect(recommendation?.reason).toBe('alternating_approaches')
  })

  it('does not stall on disposition without host evidence', async () => {
    const attempts = [1, 2, 3, 4].map((n) =>
      loopAttempt(n, {
        value: 100,
        delta: n === 1 ? null : { value: 0, unit: 'failures', reliability: 'stable' }
      })
    )
    const decided = decidedFor({
      objective: improveObjective,
      scope: SCOPE,
      counts: [
        [100, 100],
        [100, 100],
        [100, 100],
        [100, 100]
      ]
    })
    const events = [
      editFile('e2', FILE_A, 65_000, 2),
      editFile('e3', FILE_B, 125_000, 4),
      editFile('e4', FILE_A, 185_000, 6)
    ]
    const { provider } = trajectoryHarness({ events, attempts, loop: decided.loop })
    const { input, recommendation } = await assess(decided, provider)
    const signal = (input?.signals ?? []).find((entry) => entry.pattern === 'alternation')
    expect(signal).toBeDefined()
    expect(signal?.confidence).toBeLessThan(0.6)
    expect(recommendation?.action).toBe('continue')
  })

  it('starts a new comparison window for a changed queue item', async () => {
    const attempts = [1, 2, 3].map((n) =>
      loopAttempt(n, {
        queueItemId: 'item:q1#0',
        value: 100,
        observations: [measureObs('passed')],
        delta: n === 1 ? null : { value: 0, unit: 'failures', reliability: 'stable' }
      })
    )
    const decided = decidedFor({
      objective: improveObjective,
      scope: 'item:q2#0',
      counts: [
        [100, 100],
        [100, 100],
        [100, 100]
      ],
      firstN: 4
    })
    const events = [
      editFile('e1', FILE_A, 5_000, 1),
      editFile('e2', FILE_B, 65_000, 2),
      editFile('e3', FILE_A, 125_000, 3)
    ]
    const { provider, calls } = trajectoryHarness({ events, attempts, loop: decided.loop })
    const { input, recommendation } = await assess(decided, provider)
    expect(calls).toEqual([])
    expect(input?.signals ?? []).toEqual([])
    expect(recommendation?.action).toBe('continue')
  })

  it('leaves decisions unchanged with the trace store disabled', async () => {
    const attempts = [1, 2, 3, 4].map((n) =>
      loopAttempt(n, {
        value: 100,
        observations: [measureObs('passed')],
        delta: n === 1 ? null : { value: 0, unit: 'failures', reliability: 'stable' }
      })
    )
    const decided = decidedFor({
      objective: improveObjective,
      scope: SCOPE,
      counts: [
        [100, 100],
        [100, 100],
        [100, 100],
        [100, 100]
      ]
    })
    const events = [
      editFile('e2', FILE_A, 65_000, 2),
      editFile('e3', FILE_B, 125_000, 4),
      editFile('e4', FILE_A, 185_000, 6)
    ]
    const disabled = trajectoryHarness({ events, attempts, loop: decided.loop, enabled: false })
    const off = await assess(decided, disabled.provider)
    const plain = await assess(decided, undefined)
    expect(disabled.calls).toEqual([])
    expect(off.input?.signals ?? []).toEqual([])
    expect(off.input).toEqual(plain.input)
    expect(off.recommendation).toEqual(plain.recommendation)
    expect(off.recommendation?.action).toBe('continue')
    const standardHarness = createHarness({
      paid: true,
      workspace: 'folder',
      loop: { worktreeId: 'folder:folder-1', workspaceKind: 'folder' }
    })
    const standard = await loopProgressInput(
      {
        loop: standardHarness.row(),
        input: decided.input,
        action: decided.action,
        explanation: decided.explanation,
        mayChangeCourse: false
      },
      [],
      { attempts: standardHarness.deps.attempts }
    )
    expect(standard).toBeNull()
  })

  it('files no duplicate advice after a restart', async () => {
    const attempts = [1, 2, 3, 4].map((n) =>
      loopAttempt(n, {
        value: 100,
        observations: [measureObs('passed')],
        delta: n === 1 ? null : { value: 0, unit: 'failures', reliability: 'stable' }
      })
    )
    const decided = decidedFor({
      objective: improveObjective,
      scope: SCOPE,
      counts: [
        [100, 100],
        [100, 100],
        [100, 100],
        [100, 100]
      ]
    })
    const events = [
      editFile('e2', FILE_A, 65_000, 2),
      editFile('e3', FILE_B, 125_000, 4),
      editFile('e4', FILE_A, 185_000, 6)
    ]
    const { provider } = trajectoryHarness({ events, attempts, loop: decided.loop })
    const sources = decided.harness.deps.referee
    if (!sources) {
      throw new Error('harness referee sources missing')
    }
    const deps = { ...decided.harness.deps, referee: sources, trajectoryFindings: provider }
    const args = {
      loop: decided.loop,
      input: decided.input,
      action: decided.action,
      explanation: decided.explanation,
      stands: () => true,
      halt: new AbortController().signal,
      mayChangeCourse: decided.mayChangeCourse
    }
    const now = () => T0 + 600_000
    const accrue = () => undefined
    await new LoopReferee('loop-1', deps, now, accrue).afterDecision(args)
    const filed = sources.records.list('loop-1')
    expect(filed).toHaveLength(1)
    expect(filed[0]?.record.recommendation?.action).toBe('reset')
    const outcome = await new LoopReferee('loop-1', deps, now, accrue).afterDecision(args)
    expect(outcome).toEqual({ kind: 'proceed' })
    const afterRestart = sources.records.list('loop-1')
    expect(afterRestart).toHaveLength(1)
    expect(
      afterRestart.filter((entry) => entry.record.recommendation?.action === 'reset')
    ).toHaveLength(1)
  })
})
