import { describe, expect, it } from 'vitest'
import type { AgentJournalToolCallItem } from '../../shared/agent-session-journal-types'
import type { WorkspaceKey } from '../../shared/folder-workspace-types'
import { DEFAULT_STAGE_LIMITS } from '../../shared/fork-workstreams/workstream-pipeline-schema'
import type {
  PipelineStage,
  StageSessionBinding
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Decision } from '../../shared/fork-workstreams/workstream-decision-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import {
  MONITOR_POLL_MS,
  ORCHESTRATOR_REWAKE_MS,
  ORCHESTRATOR_UNRESPONSIVE_MS,
  PipelineMonitor,
  UNANSWERED_QUESTION_MS,
  type ObservedStageSession
} from './pipeline-monitor'
import { createEmptyStageState } from './pipeline-stage-helpers'
import { newTaskGraphState, newTaskRecord } from './task-graph-model'
import type { WorkstreamSignal } from './workstream-service-ports'

const MINUTE = 60_000
const MEMBER_API: WorkspaceKey = 'worktree:wt-api'

function makeBinding(overrides: Partial<StageSessionBinding> = {}): StageSessionBinding {
  return {
    sessionId: 'sess_1',
    role: 'work',
    memberKey: MEMBER_API,
    hostId: 'local',
    surface: 'chat',
    agent: 'claude',
    model: 'claude-sonnet-4-5',
    family: 'claude',
    castReason: 'default',
    round: 1,
    relaunchOf: null,
    taintedAsAuthor: false,
    startedAt: '2026-12-07T10:00:00.000Z',
    endedAt: null,
    ...overrides
  }
}

function makeStage(overrides: Partial<PipelineStage> = {}): PipelineStage {
  return {
    id: 'implement',
    name: 'Implement',
    skill: null,
    prompt: 'Implement',
    interactive: false,
    cast: null,
    continueSession: false,
    gate: { kind: 'orchestrator' },
    rounds: null,
    inputs: [],
    outputs: [],
    handoffTemplate: null,
    handoffApproval: false,
    skipConditions: [],
    required: false,
    limits: { ...DEFAULT_STAGE_LIMITS },
    ...overrides
  }
}

function createMonitorHarness(
  args: {
    stage?: PipelineStage
    bindings?: StageSessionBinding[]
    rewakeSentAt?: string | null
    orchestratorUnresponsiveSince?: string | null
    cancelTurn?: (sessionId: string, turnId?: string) => Promise<unknown>
    stopTerminalTurn?: (sessionId: string) => Promise<unknown>
    fileForPipeline?: PipelineMonitor['deps']['decisions']['fileForPipeline']
    onScopedWorkerReturned?: (workstreamId: string, stageId: string, sessionId: string) => void
  } = {}
) {
  let clock = Date.parse('2026-12-07T10:00:00.000Z')
  const stage = args.stage ?? makeStage()
  const stageState = createEmptyStageState(stage.id)
  stageState.status = 'open'
  stageState.sessions = args.bindings ?? [makeBinding()]

  let record: Workstream = {
    id: 'ws_1',
    schemaVersion: 1,
    name: 'QRK-91',
    slug: 'qrk-91',
    ownerHostId: 'local',
    createdAt: '2026-12-07T09:50:00.000Z',
    updatedAt: '2026-12-07T09:50:00.000Z',
    archivedAt: null,
    tracker: null,
    branchBase: 'main',
    settings: { workerCap: 4, defaultWorkerAgent: 'claude', liaisonEnabled: true },
    home: { hostId: 'local', workspaceKey: 'folder:home_1', folderPath: '/tmp/home' },
    orchestrator: {
      agent: 'claude',
      model: null,
      agentSessionId: 'orch_1',
      providerSessionId: null,
      state: 'running',
      restarts: []
    },
    runId: 'run_1',
    members: [
      {
        hostId: 'local',
        workspaceKey: MEMBER_API,
        ownership: 'owned',
        repoIdentity: 'repo-api',
        branch: 'you/qrk-91',
        addedAt: '2026-12-07T09:50:00.000Z',
        addedBy: 'orchestrator'
      }
    ],
    todos: [],
    activity: [],
    decisions: [],
    rules: [],
    pipelineRun: {
      id: 'prun_1',
      pipelineId: 'feature',
      definition: {
        id: 'feature',
        name: 'Feature',
        description: '',
        defaultFor: [],
        stages: [stage]
      },
      status: 'running',
      currentStageId: stage.id,
      stages: { [stage.id]: stageState },
      orchestratorUnresponsiveSince: args.orchestratorUnresponsiveSince ?? null,
      rewakeSentAt: args.rewakeSentAt ?? null,
      appliedAt: '2026-12-07T10:00:00.000Z',
      updatedAt: '2026-12-07T10:00:00.000Z'
    }
  }

  const signals: { target: 'orchestrator' | 'liaison'; signal: WorkstreamSignal }[] = []
  const filedDecisions: {
    params: Parameters<PipelineMonitor['deps']['decisions']['fileForPipeline']>[1]
    decision: Decision
  }[] = []
  const canceledTurns: { sessionId: string; turnId?: string }[] = []
  const stoppedTerminals: string[] = []
  const fencedRuns: string[] = []
  const unresponsiveNotified: string[] = []
  const unresponsiveDismissed: string[] = []
  const observations = new Map<string, ObservedStageSession>()
  let treeFingerprint = 'fp_1'
  let oldestUnread: number | null = null
  let orchestratorWorking = false
  const timers: { run: () => void; delayMs: number; cancelled: boolean }[] = []

  const monitor = new PipelineMonitor({
    workstreams: {
      get: () => ({ workstream: structuredClone(record) }),
      mutate: async (_id, change) => {
        const draft = structuredClone(record)
        change(draft)
        record = draft
        return structuredClone(record)
      },
      activeIds: async () => [record.id]
    },
    decisions: {
      fileForPipeline: async (wsId, params) => {
        if (args.fileForPipeline) {
          return args.fileForPipeline(wsId, params)
        }
        const decision: Decision = {
          id: `dec_${filedDecisions.length + 1}`,
          number: filedDecisions.length + 1,
          question: params.question,
          options: params.options,
          presented: null,
          refs: { todoIds: [], workerSessionIds: params.refs?.workerSessionIds ?? [] },
          floor: null,
          source: {
            kind: 'pipeline',
            workerSessionId: params.workerSessionId ?? null,
            requestId: null
          },
          state: 'waiting-on-you',
          askId: null,
          batchId: null,
          sentAt: null,
          settlement: null,
          history: [],
          retired: false,
          createdAt: new Date(clock).toISOString(),
          updatedAt: new Date(clock).toISOString(),
          stage: params.stage
        }
        record = { ...record, decisions: [...(record.decisions ?? []), decision] }
        filedDecisions.push({ params, decision })
        return { decision }
      }
    },
    signal: (_id, sig, target = 'orchestrator') => signals.push({ target, signal: sig }),
    observeSession: (binding) =>
      observations.get(binding.sessionId) ?? {
        alive: true,
        status: 'working',
        lastActivityAt: clock
      },
    resolveLocalWorkspace: () => ({
      kind: 'git',
      path: '/tmp/api',
      repoId: 'repo-api',
      branch: 'you/qrk-91'
    }),
    readTreeFingerprint: async () => treeFingerprint,
    cancelTurn: async (sessionId, turnId) => {
      if (args.cancelTurn) {
        await args.cancelTurn(sessionId, turnId)
      }
      canceledTurns.push({ sessionId, turnId })
    },
    stopTerminalTurn: async (sessionId) => {
      if (args.stopTerminalTurn) {
        await args.stopTerminalTurn(sessionId)
      }
      stoppedTerminals.push(sessionId)
    },
    ...(args.onScopedWorkerReturned ? { onScopedWorkerReturned: args.onScopedWorkerReturned } : {}),
    oldestUnreadSignalAt: () => oldestUnread,
    isOrchestratorWorking: () => orchestratorWorking,
    fenceOrchestratorMailbox: (runId) => {
      fencedRuns.push(runId)
    },
    notifyOrchestratorUnresponsive: (ws) => {
      unresponsiveNotified.push(ws.id)
    },
    dismissOrchestratorUnresponsiveNotice: (wsId) => {
      unresponsiveDismissed.push(wsId)
    },
    now: () => clock,
    setTimer: (run, delayMs) => {
      const entry = { run, delayMs, cancelled: false }
      timers.push(entry)
      return {
        cancel: () => {
          entry.cancelled = true
        }
      }
    }
  })

  return {
    monitor,
    signals,
    filedDecisions,
    canceledTurns,
    stoppedTerminals,
    fencedRuns,
    unresponsiveNotified,
    unresponsiveDismissed,
    observations,
    timers,
    getWorkstream: () => structuredClone(record),
    mutateWorkstream: (fn: (draft: Workstream) => void) => {
      const draft = structuredClone(record)
      fn(draft)
      record = draft
    },
    setTreeFingerprint: (fp: string) => {
      treeFingerprint = fp
    },
    setOldestUnread: (ts: number | null) => {
      oldestUnread = ts
    },
    setOrchestratorWorking: (working: boolean) => {
      orchestratorWorking = working
    },
    advance: async (ms: number) => {
      clock += ms
      await monitor.tick()
    },
    advanceClockOnly: (ms: number) => {
      clock += ms
    },
    now: () => clock
  }
}

describe('PipelineMonitor', () => {
  it('SC-16: promotes unanswered worker prompt after 5m with skipBatchWindow and workerSessionId', async () => {
    const h = createMonitorHarness()
    await h.monitor.tick()

    h.monitor.onWorkerNeedsInput('sess_1', {
      question: 'Update the paste snapshot?',
      options: [
        { id: 'yes', label: 'Yes' },
        { id: 'no', label: 'No' }
      ]
    })

    // 4m59s: not filed yet
    await h.advance(UNANSWERED_QUESTION_MS - 1000)
    expect(h.filedDecisions).toHaveLength(0)

    // 5m00s: signals stage-question-unanswered and files unanswered-question
    await h.advance(1000)
    expect(h.signals.map((s) => s.signal.kind)).toContain('stage-question-unanswered')
    expect(h.filedDecisions).toHaveLength(1)
    expect(h.filedDecisions[0]?.params.skipBatchWindow).toBe(true)
    expect(h.filedDecisions[0]?.params.workerSessionId).toBe('sess_1')
    expect(h.filedDecisions[0]?.params.stage.kind).toBe('unanswered-question')

    // Resolving before 5m cancels escalation
    const h2 = createMonitorHarness()
    await h2.monitor.tick()
    h2.monitor.onWorkerNeedsInput('sess_1', { question: 'Proceed?' })
    await h2.advance(3 * MINUTE)
    h2.monitor.onWorkerResolved('sess_1')
    await h2.advance(5 * MINUTE)
    expect(h2.filedDecisions).toHaveLength(0)
  })

  it('SC-17: emits no-progress after 20m, soft limit at 30m, cancels turn at 60m hard limit, and resets timers on continue', async () => {
    const h = createMonitorHarness()
    await h.monitor.tick()

    // 20m without file change -> stage-session-no-progress
    await h.advance(20 * MINUTE)
    expect(h.signals.map((s) => s.signal.kind)).toContain('stage-session-no-progress')

    // 30m working -> stage-session-over-budget once
    await h.advance(10 * MINUTE)
    expect(h.signals.filter((s) => s.signal.kind === 'stage-session-over-budget')).toHaveLength(1)

    // 60m working -> cancelTurn (keeps session open) + stage-stuck activity + stuck-hard-limit decision
    await h.advance(30 * MINUTE)
    expect(h.canceledTurns).toEqual([{ sessionId: 'sess_1', turnId: undefined }])
    expect(h.getWorkstream().activity.some((a) => a.kind === 'stage-stuck')).toBe(true)
    expect(h.filedDecisions).toHaveLength(1)
    expect(h.filedDecisions[0]?.params.stage.kind).toBe('stuck-hard-limit')

    // Terminal worker uses stopTerminalTurn instead of cancelTurn
    const hTerm = createMonitorHarness({
      bindings: [makeBinding({ sessionId: 'term_1', surface: 'terminal' })]
    })
    await hTerm.monitor.tick()
    await hTerm.advance(60 * MINUTE)
    expect(hTerm.stoppedTerminals).toEqual(['term_1'])
    expect(hTerm.canceledTurns).toHaveLength(0)

    // resetSessionTimers lets session work again without immediately re-triggering
    h.monitor.resetSessionTimers('sess_1')
    await h.advance(10 * MINUTE)
    expect(h.canceledTurns).toHaveLength(1)
  })

  it('SC-18: marks binding ended and signals stage-session-ended-early on unexpected exit', async () => {
    const h = createMonitorHarness()
    await h.monitor.tick()

    await h.monitor.onSessionEnded('sess_1')
    expect(h.getWorkstream().pipelineRun?.stages.implement?.sessions[0]?.endedAt).not.toBeNull()
    expect(h.signals.map((s) => s.signal.kind)).toEqual(['stage-session-ended-early'])

    // Also via observeSession returning alive: false
    const h2 = createMonitorHarness()
    await h2.monitor.tick()
    h2.observations.set('sess_1', { alive: false, status: 'idle' })
    await h2.advance(MONITOR_POLL_MS)
    expect(h2.signals.map((s) => s.signal.kind)).toEqual(['stage-session-ended-early'])
  })

  describe('scoped workers of a task-graph stage', () => {
    function taskGraphHarness(role: StageSessionBinding['role']) {
      const returned: string[] = []
      const h = createMonitorHarness({
        stage: makeStage({ kind: 'task-graph' }),
        bindings: [makeBinding({ role, round: null })],
        onScopedWorkerReturned: (_workstreamId, stageId, sessionId) => {
          returned.push(`${stageId}:${sessionId}`)
        }
      })
      h.mutateWorkstream((draft) => {
        const state = draft.pipelineRun?.stages.implement
        if (state) {
          state.taskGraph = {
            ...newTaskGraphState(),
            records: {
              A: {
                ...newTaskRecord(),
                status: 'running',
                sessionId: role === 'check' ? 'sess_worker' : 'sess_1'
              }
            }
          }
        }
      })
      return { h, returned }
    }

    it('reports an ended worker session to the stage instead of signalling ended-early', async () => {
      const { h, returned } = taskGraphHarness('work')
      await h.monitor.tick()
      h.observations.set('sess_1', { alive: false, status: 'idle' })

      await h.advance(MONITOR_POLL_MS)

      expect(returned).toEqual(['implement:sess_1'])
      expect(h.signals).toEqual([])
      expect(h.getWorkstream().pipelineRun?.stages.implement?.sessions[0]?.endedAt).not.toBeNull()
    })

    it('reports a worker that finished its turn once, without an idle signal or no-progress alarm', async () => {
      const { h, returned } = taskGraphHarness('work')
      await h.monitor.tick()
      h.observations.set('sess_1', { alive: true, status: 'idle', hasCompletedTurn: true })

      await h.advance(MONITOR_POLL_MS)
      await h.advance(MONITOR_POLL_MS)
      await h.advance(60 * MINUTE)

      expect(returned).toEqual(['implement:sess_1'])
      expect(h.signals.map((entry) => entry.signal.kind)).not.toContain('stage-session-idle')
      expect(h.signals.map((entry) => entry.signal.kind)).not.toContain('stage-session-no-progress')
    })

    it('keeps the stuck-session signal for a lens check session on the same stage', async () => {
      const { h, returned } = taskGraphHarness('check')
      await h.monitor.tick()

      await h.monitor.onSessionEnded('sess_1')

      expect(returned).toEqual([])
      expect(h.signals.map((entry) => entry.signal.kind)).toEqual(['stage-session-ended-early'])
    })
  })

  it('SC-19: fences mailbox and sends stage-rewake at 10m, then sets unresponsive and signals liaison at +10m', async () => {
    const h = createMonitorHarness()
    h.setOldestUnread(h.now())

    // While orchestrator is working, nothing triggers
    h.setOrchestratorWorking(true)
    await h.advance(ORCHESTRATOR_REWAKE_MS + MINUTE)
    expect(h.fencedRuns).toHaveLength(0)
    expect(h.signals).toHaveLength(0)

    // Orchestrator stops working -> fence + stage-rewake
    h.setOrchestratorWorking(false)
    await h.monitor.tick()
    expect(h.fencedRuns).toEqual(['run_1'])
    expect(h.getWorkstream().pipelineRun?.rewakeSentAt).not.toBeNull()
    expect(
      h.signals.some((s) => s.target === 'orchestrator' && s.signal.kind === 'stage-rewake')
    ).toBe(true)

    // Does NOT rewake a second time before +10m
    await h.advance(5 * MINUTE)
    expect(h.signals.filter((s) => s.signal.kind === 'stage-rewake')).toHaveLength(1)

    // After another 10m from rewakeSentAt -> sets orchestratorUnresponsiveSince, notifies, signals liaison
    await h.advance(ORCHESTRATOR_UNRESPONSIVE_MS)
    expect(h.getWorkstream().pipelineRun?.orchestratorUnresponsiveSince).not.toBeNull()
    expect(h.unresponsiveNotified).toEqual(['ws_1'])
    expect(
      h.signals.some(
        (s) => s.target === 'liaison' && s.signal.kind === 'stage-orchestrator-unresponsive'
      )
    ).toBe(true)

    // Acknowledging clears both markers and dismisses notification
    await h.monitor.acknowledgeOrchestratorActivity('ws_1')
    expect(h.getWorkstream().pipelineRun?.rewakeSentAt).toBeNull()
    expect(h.getWorkstream().pipelineRun?.orchestratorUnresponsiveSince).toBeNull()
    expect(h.unresponsiveDismissed).toEqual(['ws_1'])
  })

  it('pauses timers per-session (interactive or waiting) while other sessions keep ticking, and skips file checks on check role', async () => {
    // 1. Two sessions in same stage: sess_paused waits on user; sess_active keeps ticking to soft limit
    const h = createMonitorHarness({
      bindings: [
        makeBinding({ sessionId: 'sess_paused' }),
        makeBinding({ sessionId: 'sess_active' })
      ]
    })
    await h.monitor.tick()
    h.monitor.onWorkerNeedsInput('sess_paused', { question: 'Need input' })
    await h.advance(30 * MINUTE)

    expect(
      h.signals.some(
        (s) =>
          s.signal.kind === 'stage-session-over-budget' && s.signal.subject.endsWith(':sess_active')
      )
    ).toBe(true)
    expect(
      h.signals.some(
        (s) =>
          s.signal.kind === 'stage-session-over-budget' && s.signal.subject.endsWith(':sess_paused')
      )
    ).toBe(false)

    // 2. Interactive stage pauses timers
    const hInt = createMonitorHarness({
      stage: makeStage({ id: 'brainstorm', name: 'Brainstorm', interactive: true })
    })
    await hInt.monitor.tick()
    await hInt.advance(65 * MINUTE)
    expect(hInt.canceledTurns).toHaveLength(0)
    expect(hInt.filedDecisions).toHaveLength(0)

    // 3. Check role never runs file-change no-progress checks
    const hCheck = createMonitorHarness({
      bindings: [makeBinding({ sessionId: 'check_1', role: 'check' })]
    })
    await hCheck.monitor.tick()
    await hCheck.advance(25 * MINUTE)
    expect(hCheck.signals.some((s) => s.signal.kind === 'stage-session-no-progress')).toBe(false)
  })

  it('detects 3 consecutive identical failing commands in one turn and idle/turn-ended idle', async () => {
    const h = createMonitorHarness({
      stage: makeStage({
        limits: { ...DEFAULT_STAGE_LIMITS, idleMinutes: 10, noProgressMinutes: 60 }
      })
    })
    const makeFailCall = (callId: string): AgentJournalToolCallItem => ({
      kind: 'tool-call',
      callId,
      name: 'Bash',
      state: 'failed',
      input: { command: 'pnpm   vitest  run paste.test.ts' },
      exitCode: 1,
      output: {
        head: 'AssertionError: expected 1 to be 2',
        byteLength: 35,
        digest: 'd',
        truncated: false
      }
    })

    h.observations.set('sess_1', {
      alive: true,
      status: 'working',
      lastActivityAt: h.now(),
      turnId: 'turn_1',
      toolCalls: [makeFailCall('c1'), makeFailCall('c2')]
    })
    await h.monitor.tick()
    expect(h.signals.some((s) => s.signal.kind === 'stage-session-no-progress')).toBe(false)

    // 3rd identical failing command in same turn triggers no-progress
    h.observations.set('sess_1', {
      alive: true,
      status: 'working',
      lastActivityAt: h.now(),
      turnId: 'turn_1',
      toolCalls: [makeFailCall('c1'), makeFailCall('c2'), makeFailCall('c3')]
    })
    await h.advance(MONITOR_POLL_MS)
    expect(h.signals.some((s) => s.signal.kind === 'stage-session-no-progress')).toBe(true)

    // Turn ended while stage stays open -> stage-session-idle
    h.observations.set('sess_1', {
      alive: true,
      status: 'idle',
      hasCompletedTurn: true,
      turnId: 'turn_1'
    })
    await h.advance(MONITOR_POLL_MS)
    expect(h.signals.some((s) => s.signal.kind === 'stage-session-idle')).toBe(true)

    // Start/stop timer scheduling check
    h.monitor.start()
    expect(h.timers).toHaveLength(1)
    expect(h.timers[0]?.delayMs).toBe(MONITOR_POLL_MS)
    h.monitor.stop()
    expect(h.timers[0]?.cancelled).toBe(true)
  })

  it('retries only the failed side of hard-limit handling (interrupt vs decision filing) until resolved or session ends', async () => {
    let failCancel = true
    const h = createMonitorHarness({
      cancelTurn: async () => {
        if (failCancel) {
          throw new Error('session busy')
        }
      }
    })
    await h.monitor.tick()

    await h.advance(60 * MINUTE)
    expect(h.canceledTurns).toHaveLength(0)
    expect(h.filedDecisions).toHaveLength(1)
    expect(h.filedDecisions[0]?.params.stage.kind).toBe('stuck-hard-limit')
    const stuckActivity = h.getWorkstream().activity.find((a) => a.kind === 'stage-stuck')
    expect(stuckActivity?.summary).toContain('interrupt failed: session busy')

    // Subsequent tick retries ONLY the failed interrupt without re-filing stuck-hard-limit
    failCancel = false
    await h.advance(MONITOR_POLL_MS)
    expect(h.filedDecisions).toHaveLength(1)
    expect(h.canceledTurns).toHaveLength(1)

    // Once both succeeded, further ticks do neither
    await h.advance(MONITOR_POLL_MS)
    expect(h.filedDecisions).toHaveLength(1)
    expect(h.canceledTurns).toHaveLength(1)

    // Terminal worker also retries stopTerminalTurn until it succeeds or the session ends
    let terminalInterruptAttempts = 0
    const hTerm = createMonitorHarness({
      bindings: [makeBinding({ sessionId: 'term_1', surface: 'terminal' })],
      stopTerminalTurn: async () => {
        terminalInterruptAttempts += 1
        throw new Error('terminal busy')
      }
    })
    await hTerm.monitor.tick()
    await hTerm.advance(60 * MINUTE)
    expect(hTerm.filedDecisions).toHaveLength(1)
    expect(terminalInterruptAttempts).toBe(1)

    await hTerm.advance(MONITOR_POLL_MS)
    expect(hTerm.filedDecisions).toHaveLength(1)
    expect(terminalInterruptAttempts).toBe(2)

    hTerm.observations.set('term_1', { alive: false, status: 'idle' })
    await hTerm.advance(MONITOR_POLL_MS)
    expect(terminalInterruptAttempts).toBe(2)
    await hTerm.advance(MONITOR_POLL_MS)
    expect(terminalInterruptAttempts).toBe(2)

    // If filing the decision fails after interrupt succeeded, next tick retries ONLY filing
    let failFile = true
    let fallbackCalls = 0
    const hRetry = createMonitorHarness({
      fileForPipeline: async (_wsId, params) => {
        if (failFile) {
          throw new Error('transient filing failure')
        }
        fallbackCalls += 1
        const decision: Decision = {
          id: `dec_retry_${fallbackCalls}`,
          number: fallbackCalls,
          question: params.question,
          options: params.options,
          presented: null,
          refs: { todoIds: [], workerSessionIds: params.refs?.workerSessionIds ?? [] },
          floor: null,
          source: { kind: 'pipeline', workerSessionId: null, requestId: null },
          state: 'waiting-on-you',
          askId: null,
          batchId: null,
          sentAt: null,
          settlement: null,
          history: [],
          retired: false,
          createdAt: new Date(hRetry.now()).toISOString(),
          updatedAt: new Date(hRetry.now()).toISOString(),
          stage: params.stage
        }
        hRetry.filedDecisions.push({ params, decision })
        return { decision }
      }
    })
    await hRetry.monitor.tick()
    await hRetry.advance(60 * MINUTE)
    expect(hRetry.filedDecisions).toHaveLength(0)
    expect(hRetry.canceledTurns).toHaveLength(1)

    failFile = false
    await hRetry.advance(MONITOR_POLL_MS)
    expect(hRetry.filedDecisions).toHaveLength(1)
    expect(hRetry.filedDecisions[0]?.params.stage.kind).toBe('stuck-hard-limit')
    expect(hRetry.canceledTurns).toHaveLength(1)

    // Does not retry again once decision succeeds
    await hRetry.advance(MONITOR_POLL_MS)
    expect(hRetry.filedDecisions).toHaveLength(1)
    expect(hRetry.canceledTurns).toHaveLength(1)
  })
})
