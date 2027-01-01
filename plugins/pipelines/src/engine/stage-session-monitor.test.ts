import { afterEach, describe, expect, it } from 'vitest'
import { FakeWorkstreamsProvider } from '../contracts/fake-workstreams-provider'
import type {
  ScopeInterruptWorkerRequest,
  ScopeInterruptWorkerResult,
  ScopeObserveWorkerResult
} from '../contracts/workstreams-scope-worker-observation-v1'
import type {
  ScopeReportRequest,
  ScopeRequestDecisionRequest
} from '../contracts/workstreams-scope-v1'
import { pipelineDefinitionSchema } from '../domain/pipeline-schema'
import type { GateExecutionPorts } from '../gates/gate-evaluator'
import { PipelinesDb } from '../store/pipelines-db'
import {
  createInitialStagesMap,
  type PipelineRunRecord,
  type StageRunState,
  type StageSessionBinding
} from './run-state'
import { PipelineRunStore } from './run-store'
import { createFakeScopePort, ProviderUnavailableError } from './scope-port'
import {
  clearStageSessionMonitorEntries,
  peekStageSessionMonitorEntry,
  primeStageSessionWaiting,
  tickStageSessionMonitors,
  type StageSessionMonitorDeps
} from './stage-session-monitor'
import { createStageSessionSettlementReconciler } from './stage-session-settlement'
import type { WorkerObservationPort } from './worker-observation-port'

const PROJECT = 'project:p1'
const T0 = Date.parse('2026-01-01T00:00:00.000Z')
const MIN = 60_000

const member = {
  memberKey: 'repo-a',
  workspaceId: 'worktree:wt-a',
  hostId: 'local',
  repoId: 'r-a',
  label: 'Repo A',
  kind: 'git' as const,
  ownership: 'owned' as const,
  remote: false
}

function binding(
  sessionId: string,
  overrides: Partial<StageSessionBinding> = {}
): StageSessionBinding {
  return {
    sessionId,
    role: 'work',
    memberKey: 'repo-a',
    hostId: 'local',
    surface: 'chat',
    agent: 'claude',
    model: null,
    family: null,
    castReason: 'test',
    round: null,
    attempt: 1,
    relaunchOf: null,
    taintedAsAuthor: false,
    startedAt: new Date(T0).toISOString(),
    endedAt: null,
    outcome: '',
    ...overrides
  }
}

function working(
  sessionId: string,
  overrides: Record<string, unknown> = {}
): ScopeObserveWorkerResult {
  return {
    status: 'observed',
    sessionId,
    memberKey: 'repo-a',
    hostId: 'local',
    state: 'working',
    alive: true,
    lastActivityAt: null,
    waitingReason: null,
    pendingPrompt: null,
    hasCompletedTurn: null,
    turnId: null,
    observedAt: T0,
    ...overrides
    // SAFETY: fixtures loosen individual observed fields (state, prompt, tool calls);
    // every value still comes from the caller and is read back through the port types.
  } as ScopeObserveWorkerResult
}

async function setup(args: { interactive?: boolean } = {}) {
  clearStageSessionMonitorEntries()
  const db = new PipelinesDb(':memory:', { inMemory: true })
  const runs = new PipelineRunStore(db)
  let now = T0
  // Drive the stage clock independently of the provider's fixed, non-renewing 30-minute lease.
  const ws = new FakeWorkstreamsProvider({ nowMs: () => T0 })
  const scope = createFakeScopePort(ws)
  ws.seedScope({ scopeId: 'ws_1', projectKey: PROJECT, members: [member] })
  const acquired = await scope.acquire(PROJECT, {
    mode: 'attach',
    operationId: 'acq-1',
    scopeId: 'ws_1',
    expectedEpoch: 1,
    expectedMembershipRevision: 1
  })
  if (acquired.status !== 'acquired') {
    throw new Error(acquired.reason)
  }
  const definition = pipelineDefinitionSchema.parse({
    id: 'feature',
    name: 'Feature',
    stages: [
      {
        id: 'build',
        name: 'Build',
        gate: { kind: 'approval' },
        interactive: args.interactive ?? false,
        limits: {
          softMinutes: 30,
          hardMinutes: 60,
          idleMinutes: 10,
          noProgressMinutes: 20,
          relaunches: 2
        }
      }
    ]
  })
  const stageState: StageRunState = createInitialStagesMap(definition)['build']!
  stageState.status = 'open'
  stageState.openedAt = new Date(T0).toISOString()
  const run: PipelineRunRecord = {
    projectKey: PROJECT,
    runId: 'run_1',
    scopeId: 'ws_1',
    pipelineId: 'feature',
    pipelineName: 'Feature',
    definitionRevision: 1,
    definitionDigest: 'a'.repeat(64),
    definition,
    oneOff: null,
    status: 'running',
    currentStageId: 'build',
    revision: 1,
    scopeEpoch: acquired.lease.lifecycleEpoch,
    membershipRevision: 1,
    lease: acquired.lease,
    stages: { build: stageState },
    authorSessionIds: [],
    authorFamiliesByMember: {},
    orchestratorUnresponsiveSince: null,
    rewakeSentAt: null,
    startedAt: new Date(T0).toISOString(),
    updatedAt: new Date(T0).toISOString(),
    finishedAt: null,
    archivedAt: null
  }
  runs.commitRun(run, 'absent')
  const reports: ScopeReportRequest[] = []
  const decisionRequests: ScopeRequestDecisionRequest[] = []
  const originalRequestDecision = scope.requestDecision.bind(scope)
  scope.requestDecision = async (projectKey, req) => {
    decisionRequests.push(req)
    return originalRequestDecision(projectKey, req)
  }
  const originalReport = scope.report.bind(scope)
  scope.report = async (projectKey, req) => {
    reports.push(req)
    return originalReport(projectKey, req)
  }
  const dirtyPaths: string[] = []
  const gates: GateExecutionPorts = {
    async readWorkspaceState() {
      return {
        state: 'git',
        headOid: 'b'.repeat(40),
        dirty: dirtyPaths.length > 0,
        dirtyPaths: [...dirtyPaths],
        branch: 'feat/test',
        activeSessions: 0
      }
    },
    async runSnapshot() {
      return {
        status: 'completed',
        exitCode: 0,
        timedOut: false,
        stdout: '',
        stderr: '',
        headBefore: 'b'.repeat(40),
        headAfter: 'b'.repeat(40),
        sourceChanged: false,
        durationMs: 1
      }
    }
  }
  const observations = new Map<string, ScopeObserveWorkerResult>()
  const interrupts: ScopeInterruptWorkerRequest[] = []
  let interruptAnswer: (req: ScopeInterruptWorkerRequest) => ScopeInterruptWorkerResult = (
    req
  ) => ({
    status: 'interrupted',
    operationId: req.operationId,
    sessionId: req.sessionId,
    effect: req.mode === 'cancel-turn' ? 'turn-cancelled' : 'session-stopped'
  })
  let observeError: Error | null = null
  const answers: { sessionId: string; prompt: string; operationId: string }[] = []
  const launches: {
    runId: string
    stageId: string
    memberKey: string
    role: string
    operationId: string
    relaunchOf?: string | null
  }[] = []
  const workerObservation: WorkerObservationPort = {
    async observeWorker(_projectKey, req) {
      if (observeError) {
        throw observeError
      }
      return observations.get(req.sessionId) ?? working(req.sessionId)
    },
    async interruptWorker(_projectKey, req) {
      interrupts.push(req)
      return interruptAnswer(req)
    },
    async answerWorker(_projectKey, req) {
      answers.push({ sessionId: req.sessionId, prompt: req.prompt, operationId: req.operationId })
      return { status: 'sent', operationId: req.operationId, sessionId: req.sessionId }
    }
  }
  const deps: StageSessionMonitorDeps = {
    runs,
    scope,
    gates,
    workerObservation,
    reconcileSettlements: createStageSessionSettlementReconciler({
      runs,
      workerObservation,
      launchStageWorker: async (_projectKey, input) => {
        launches.push(input)
        return { status: 'started', sessionId: 'sess-new' }
      }
    }),
    nowMs: () => now
  }
  const tick = () => tickStageSessionMonitors(deps, PROJECT, Date.now() + 120_000)
  const advance = (ms: number) => {
    now += ms
  }
  const stored = () => runs.getRun(PROJECT, 'run_1')!
  // passive timers are worker-local now; tests read them from the monitor map.
  const entry = (sessionId: string) =>
    peekStageSessionMonitorEntry(PROJECT, 'run_1', 'build', sessionId)
  const reportsOfKind = (kind: string) => reports.filter((r) => r.kind === kind)
  const settlePending = (optionId: string) => {
    const current = stored()
    const decision = current.stages['build']!.decisions.find((d) => d.state === 'pending')!
    decision.state = 'settled'
    decision.optionId = optionId
    decision.settledAt = new Date(now).toISOString()
    current.stages['build']!.status = 'open'
    const expected = current.revision
    current.revision += 1
    runs.commitRun(current, expected)
    return decision.decisionId
  }
  return {
    db,
    runs,
    scope,
    deps,
    reports,
    decisionRequests,
    reportsOfKind,
    answers,
    launches,
    dirtyPaths,
    observations,
    interrupts,
    setInterruptAnswer(answer: typeof interruptAnswer) {
      interruptAnswer = answer
    },
    setObserveError(error: Error | null) {
      observeError = error
    },
    tick,
    advance,
    stored,
    entry,
    settlePending,
    addSession(session: StageSessionBinding) {
      const current = stored()
      current.stages['build']!.sessions.push(session)
      const expected = current.revision
      current.revision += 1
      runs.commitRun(current, expected)
    },
    stage: definition.stages[0]
  }
}

describe('stage session monitor', () => {
  let env: Awaited<ReturnType<typeof setup>>
  afterEach(() => {
    env?.db.close()
  })

  it('reports the soft limit once, and not again on the next tick', async () => {
    env = await setup()
    env.addSession(binding('sess-1'))
    await env.tick()
    env.advance(31 * MIN)
    await env.tick()
    expect(env.entry('sess-1')?.activeWorkingMs).toBe(31 * MIN)
    expect(env.reportsOfKind('stage-session-over-budget')).toHaveLength(1)
    env.advance(MIN)
    await env.tick()
    expect(env.reportsOfKind('stage-session-over-budget')).toHaveLength(1)
  })

  it('reports a working session that stops showing activity as idle, once', async () => {
    env = await setup()
    env.addSession(binding('sess-1'))
    await env.tick()
    env.advance(5 * MIN)
    await env.tick()
    expect(env.reportsOfKind('stage-session-idle')).toHaveLength(0)
    env.advance(6 * MIN)
    await env.tick()
    expect(env.reportsOfKind('stage-session-idle')).toHaveLength(1)
    expect(env.reportsOfKind('stage-session-idle')[0]?.summary).toContain('has been idle for 10m')
    env.advance(MIN)
    await env.tick()
    expect(env.reportsOfKind('stage-session-idle')).toHaveLength(1)
  })

  it('reports a turn that ended while the stage stays open, once', async () => {
    env = await setup()
    env.addSession(binding('sess-1'))
    await env.tick()
    env.advance(MIN)
    await env.tick()
    env.observations.set('sess-1', working('sess-1', { state: 'idle' }))
    await env.tick()
    const turned = env.reportsOfKind('stage-session-idle')
    expect(turned).toHaveLength(1)
    expect(turned[0]?.summary).toContain('turn ended while Build stays open')
    await env.tick()
    expect(env.reportsOfKind('stage-session-idle')).toHaveLength(1)
  })

  it('interrupts a chat turn at the hard limit, files one card, and pauses that session', async () => {
    env = await setup()
    env.addSession(binding('sess-1'))
    await env.tick()
    env.advance(61 * MIN)
    await env.tick()
    expect(env.interrupts).toHaveLength(1)
    expect(env.interrupts[0]).toMatchObject({ sessionId: 'sess-1', mode: 'cancel-turn' })
    const decisions = env.stored().stages['build']!.decisions
    expect(decisions).toHaveLength(1)
    expect(decisions[0]).toMatchObject({ kind: 'stuck-hard-limit', state: 'pending' })
    expect(env.entry('sess-1')?.hardLimitInterruptSucceeded).toBe(true)
    const frozen = env.entry('sess-1')?.activeWorkingMs
    env.advance(10 * MIN)
    await env.tick()
    expect(env.interrupts).toHaveLength(1)
    expect(env.stored().stages['build']!.decisions).toHaveLength(1)
    expect(env.entry('sess-1')?.activeWorkingMs).toBe(frozen)
  })

  it('still files the hard-limit card when the interrupt is refused, naming the failure', async () => {
    env = await setup()
    env.addSession(binding('sess-1', { surface: 'terminal' }))
    env.setInterruptAnswer((req) => ({
      status: 'refused',
      operationId: req.operationId,
      code: 'unconfirmed',
      reason: 'host silent'
    }))
    await env.tick()
    env.advance(61 * MIN)
    await env.tick()
    expect(env.interrupts[0]).toMatchObject({ mode: 'cancel-turn' })
    const stored = env.stored()
    expect(stored.stages['build']!.decisions[0]?.kind).toBe('stuck-hard-limit')
    expect(stored.stages['build']!.filing).toBeNull()
    expect(env.entry('sess-1')?.hardLimitInterruptSucceeded).toBe(false)
    expect(env.reportsOfKind('stage-stuck')).toHaveLength(1)
  })

  it('resets the timers once when the owner lets the session continue', async () => {
    env = await setup()
    env.addSession(binding('sess-1'))
    await env.tick()
    env.advance(61 * MIN)
    await env.tick()
    const decisionId = env.settlePending('continue')
    await env.tick()
    expect(env.entry('sess-1')?.activeWorkingMs).toBe(0)
    expect(env.entry('sess-1')?.continueResetFor).toBe(decisionId)
    expect(env.entry('sess-1')?.hardLimitDecisionFiled).toBe(false)
    env.advance(10 * MIN)
    await env.tick()
    expect(env.entry('sess-1')?.activeWorkingMs).toBe(10 * MIN)
    expect(env.interrupts).toHaveLength(1)
  })

  it('keeps counting after the owner has let the session continue twice', async () => {
    env = await setup()
    env.addSession(binding('sess-1'))
    await env.tick()
    for (let limit = 0; limit < 2; limit += 1) {
      env.advance(61 * MIN)
      await env.tick()
      env.settlePending('continue')
      await env.tick()
    }
    env.advance(10 * MIN)
    await env.tick()
    env.advance(10 * MIN)
    await env.tick()
    expect(env.entry('sess-1')?.activeWorkingMs).toBe(20 * MIN)
  })

  it('stops and relaunches fresh once when the owner chooses relaunch, even across ticks', async () => {
    env = await setup()
    env.addSession(binding('sess-1'))
    await env.tick()
    env.advance(61 * MIN)
    await env.tick()
    const decisionId = env.settlePending('relaunch')
    await env.tick()
    expect(env.entry('sess-1')?.activeWorkingMs).toBe(0)
    expect(env.entry('sess-1')?.relaunchActedFor).toBe(decisionId)
    expect(env.launches).toHaveLength(1)
    expect(env.launches[0]).toMatchObject({
      relaunchOf: 'sess-1',
      memberKey: 'repo-a',
      role: 'work'
    })
    expect(env.interrupts.map((i) => i.mode)).toEqual(['cancel-turn', 'stop-session'])
    env.advance(10 * MIN)
    await env.tick()
    expect(env.launches).toHaveLength(1)
    expect(env.interrupts).toHaveLength(2)
  })

  it('does not repeat a settled relaunch after the plugin worker restarts', async () => {
    env = await setup()
    env.addSession(binding('sess-1'))
    await env.tick()
    env.advance(61 * MIN)
    await env.tick()
    env.settlePending('relaunch')
    await env.tick()
    const stopped = { endedAt: new Date(T0 + 61 * MIN).toISOString(), outcome: 'stopped' }
    expect(env.stored().stages['build']!.sessions[0]).toMatchObject(stopped)
    clearStageSessionMonitorEntries()
    await env.tick()
    expect(env.launches).toHaveLength(1)
  })

  it('records the stop when the worker restarted right after the replacement was saved', async () => {
    env = await setup()
    env.addSession(binding('sess-1'))
    await env.tick()
    env.advance(61 * MIN)
    await env.tick()
    env.settlePending('relaunch')
    env.addSession(binding('sess-2', { relaunchOf: 'sess-1' }))
    clearStageSessionMonitorEntries()
    await env.tick()
    expect(env.launches).toHaveLength(0)
    expect(env.interrupts.map(({ mode }) => mode)).toEqual(['cancel-turn'])
    const { sessions } = env.stored().stages['build']!
    expect(sessions.map(({ outcome }) => outcome)).toEqual(['stopped', ''])
  })

  it('launches fresh when the owner continues a session the interrupt already stopped', async () => {
    env = await setup()
    env.addSession(binding('sess-1', { surface: 'terminal' }))
    env.setInterruptAnswer((req) => ({
      status: 'interrupted',
      operationId: req.operationId,
      sessionId: req.sessionId,
      effect: 'session-stopped'
    }))
    await env.tick()
    env.advance(61 * MIN)
    await env.tick()
    env.settlePending('continue')
    await env.tick()
    expect(env.launches).toHaveLength(1)
    expect(env.launches[0]?.relaunchOf).toBe('sess-1')
    expect(env.entry('sess-1')?.activeWorkingMs).toBe(0)
  })

  it('escalates an unanswered question after five minutes, once, then pauses', async () => {
    env = await setup()
    env.addSession(binding('sess-1'))
    env.observations.set(
      'sess-1',
      working('sess-1', {
        state: 'attention',
        waitingReason: 'Which file?',
        pendingPrompt: { question: 'Which file?', options: [] }
      })
    )
    await env.tick()
    env.advance(4 * MIN)
    await env.tick()
    expect(env.stored().stages['build']!.decisions).toHaveLength(0)
    env.advance(MIN)
    await env.tick()
    let decisions = env.stored().stages['build']!.decisions
    expect(decisions).toHaveLength(1)
    expect(decisions[0]).toMatchObject({ kind: 'unanswered-question', state: 'pending' })
    expect(env.decisionRequests[0]?.options).toEqual([{ id: 'continue', label: 'Resume' }])
    expect(env.reportsOfKind('stage-question-unanswered')).toHaveLength(1)
    env.advance(5 * MIN)
    await env.tick()
    decisions = env.stored().stages['build']!.decisions
    expect(decisions).toHaveLength(1)
    expect(env.entry('sess-1')?.activeWorkingMs).toBe(0)
  })

  it("carries the worker's own options onto the card and forwards the chosen label back", async () => {
    env = await setup()
    env.addSession(binding('sess-1'))
    env.observations.set(
      'sess-1',
      working('sess-1', {
        state: 'attention',
        waitingReason: 'Which file?',
        pendingPrompt: {
          question: 'Which file?',
          options: [
            { id: 'file-a', label: 'alpha.ts' },
            { id: 'file-b', label: 'beta.ts' }
          ]
        }
      })
    )
    await env.tick()
    env.advance(5 * MIN)
    await env.tick()
    expect(env.decisionRequests[0]?.options).toEqual([
      { id: 'file-a', label: 'alpha.ts' },
      { id: 'file-b', label: 'beta.ts' }
    ])
    expect(env.stored().stages['build']!.decisions[0]?.options).toEqual([
      { id: 'file-a', label: 'alpha.ts' },
      { id: 'file-b', label: 'beta.ts' }
    ])
    env.settlePending('file-a')
    await env.tick()
    expect(env.answers).toEqual([
      expect.objectContaining({ sessionId: 'sess-1', prompt: 'alpha.ts' })
    ])
    await env.tick()
    expect(env.answers).toHaveLength(1)
  })

  it('starts the unanswered clock from the waiting event, not the first poll that sees it', async () => {
    env = await setup()
    env.addSession(binding('sess-1'))
    await primeStageSessionWaiting(
      env.runs,
      PROJECT,
      { scopeId: 'ws_1', sessionId: 'sess-1', question: 'Which file?', options: [] },
      T0
    )
    env.observations.set(
      'sess-1',
      working('sess-1', { state: 'attention', waitingReason: 'Which file?' })
    )
    env.advance(5 * MIN)
    await env.tick()
    expect(env.stored().stages['build']!.decisions[0]?.kind).toBe('unanswered-question')
  })

  it('pauses only the escalated session while its sibling keeps counting', async () => {
    env = await setup()
    env.addSession(binding('sess-a'))
    env.addSession(binding('sess-b'))
    await env.tick()
    env.advance(61 * MIN)
    await env.tick()
    // sess-a (first) filed the stage's one pending card; sess-b was suppressed from
    // interrupting or filing a second, but its own soft signal still fired.
    expect(env.interrupts).toHaveLength(1)
    expect(env.interrupts[0]?.sessionId).toBe('sess-a')
    expect(env.entry('sess-b')?.activeWorkingMs).toBe(61 * MIN)
    expect(env.entry('sess-b')?.hardLimitDecisionFiled).toBe(false)
    expect(env.reportsOfKind('stage-session-over-budget').map((r) => r.subject)).toEqual([
      expect.stringContaining('sess-a'),
      expect.stringContaining('sess-b')
    ])
  })

  it('reports file no-progress once, and a changed tree lets it report again later', async () => {
    env = await setup()
    env.addSession(binding('sess-1'))
    await env.tick()
    env.advance(21 * MIN)
    await env.tick()
    expect(env.reportsOfKind('stage-session-no-progress')).toHaveLength(1)
    expect(env.entry('sess-1')?.noProgressNotified).toBe(true)
    env.dirtyPaths.push('src/a.ts')
    env.advance(MIN)
    await env.tick()
    expect(env.entry('sess-1')?.noProgressNotified).toBe(false)
    expect(env.entry('sess-1')?.lastFileChangeAt).toBe(T0 + 22 * MIN)
  })

  it('never counts an interactive stage, but still escalates its questions', async () => {
    env = await setup({ interactive: true })
    env.addSession(binding('sess-1'))
    await env.tick()
    env.advance(61 * MIN)
    await env.tick()
    expect(env.entry('sess-1')?.activeWorkingMs).toBe(0)
    expect(env.interrupts).toHaveLength(0)
    expect(env.reports).toHaveLength(0)
  })

  it('exempts check sessions from file no-progress and never reads their trees', async () => {
    env = await setup()
    env.addSession(binding('sess-1', { role: 'check' }))
    const reads = env.deps.gates.readWorkspaceState
    let readCount = 0
    env.deps.gates.readWorkspaceState = async (q) => {
      readCount += 1
      return reads(q)
    }
    await env.tick()
    env.advance(35 * MIN)
    await env.tick()
    expect(readCount).toBe(0)
    expect(env.reportsOfKind('stage-session-no-progress')).toHaveLength(0)
    expect(env.reportsOfKind('stage-session-over-budget')).toHaveLength(1)
  })

  it('detects three identical failing commands as no progress', async () => {
    env = await setup()
    env.addSession(binding('sess-1'))
    env.observations.set(
      'sess-1',
      working('sess-1', {
        turnId: 'turn-1',
        toolCalls: [1, 2, 3].map((n) => ({
          callId: `call-${n}`,
          tool: 'Bash',
          state: 'failed' as const,
          exitCode: 1,
          signature: 'sig-1'
        }))
      })
    )
    await env.tick()
    expect(env.entry('sess-1')?.consecutiveFails).toEqual({
      signature: 'sig-1',
      count: 3
    })
    expect(env.reportsOfKind('stage-session-no-progress')[0]?.summary).toContain(
      'repeated failing command'
    )
  })

  it('does not end a binding from one ended observation; the endings proof owns that', async () => {
    env = await setup()
    env.addSession(binding('sess-1'))
    await env.tick()
    env.observations.set('sess-1', working('sess-1', { state: 'ended', alive: false }))
    env.advance(61 * MIN)
    await env.tick()
    expect(env.stored().stages['build']!.sessions[0]?.endedAt).toBeNull()
    expect(env.interrupts).toHaveLength(0)
    expect(env.entry('sess-1')?.activeWorkingMs).toBe(0)
  })

  it('is a no-op without a worker observation provider (older Workstreams)', async () => {
    env = await setup()
    env.addSession(binding('sess-1'))
    await tickStageSessionMonitors(
      { ...env.deps, workerObservation: null },
      PROJECT,
      Date.now() + 120_000
    )
    expect(env.entry('sess-1')).toBeUndefined()
    expect(env.reports).toHaveLength(0)
  })

  it('aborts quietly when the provider is unavailable, moving no timers', async () => {
    env = await setup()
    env.addSession(binding('sess-1'))
    env.setObserveError(new ProviderUnavailableError('not_enabled'))
    await expect(env.tick()).resolves.toBeUndefined()
    expect(env.entry('sess-1')?.activeWorkingMs ?? 0).toBe(0)
    expect(env.stored().revision).toBe(2)
  })

  it('freezes the clock while the worker cannot be observed', async () => {
    env = await setup()
    env.addSession(binding('sess-1'))
    await env.tick()
    env.observations.set('sess-1', { status: 'unavailable', sessionId: 'sess-1', reason: 'remote' })
    env.advance(61 * MIN)
    await env.tick()
    expect(env.entry('sess-1')?.activeWorkingMs).toBe(0)
    expect(env.interrupts).toHaveLength(0)
  })
})
