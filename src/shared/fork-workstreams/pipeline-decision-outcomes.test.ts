import { describe, expect, it } from 'vitest'
import { applyStageDecisionOutcome, optionsForStageDecision } from './pipeline-decision-outcomes'
import { DEFAULT_STAGE_LIMITS } from './workstream-pipeline-schema'
import type { TaskGraphRunState } from './pipeline-stage-kinds-types'
import type { Decision } from './workstream-decision-types'
import type {
  PipelineRun,
  PipelineStage,
  StageDecisionKind,
  StageRunState,
  StageSessionBinding
} from './workstream-pipeline-types'
import type { Workstream } from './workstream-types'

const NOW = '2026-12-07T00:00:00.000Z'
const LATER = '2026-12-07T00:05:00.000Z'

function makeStage(overrides: Partial<PipelineStage> = {}): PipelineStage {
  return {
    id: 'stage-1',
    name: 'Stage 1',
    skill: null,
    prompt: 'Do work',
    interactive: false,
    cast: null,
    continueSession: false,
    gate: {
      kind: 'evidence',
      check: 'tests-pass',
      command: 'pnpm test',
      timeoutSeconds: 600,
      attempts: 3
    },
    rounds: null,
    inputs: [],
    outputs: [],
    handoffTemplate: null,
    handoffApproval: false,
    skipConditions: [],
    required: false,
    limits: { ...DEFAULT_STAGE_LIMITS, relaunches: 2 },
    ...overrides
  }
}

function makeStageState(stageId: string, overrides: Partial<StageRunState> = {}): StageRunState {
  return {
    stageId,
    status: 'open',
    round: 1,
    attempts: 0,
    relaunches: 0,
    consecutiveCheckErrors: 0,
    extraRounds: 0,
    extraAttempts: 0,
    extraRelaunches: 0,
    castOverrides: {},
    allowPromptOnly: false,
    startingCommitByMember: {},
    sessions: [],
    rounds: [],
    verdicts: [],
    gateResults: [],
    gateRun: null,
    checkWrittenPaths: {},
    declaredTest: null,
    lockedTest: null,
    reproTestModifiedByFix: false,
    outputs: {},
    handoffNote: null,
    passedBy: null,
    skippedBy: null,
    skipReason: null,
    openedAt: NOW,
    finishedAt: null,
    ...overrides
  }
}

function makeSession(sessionId: string, endedAt: string | null = null): StageSessionBinding {
  return {
    sessionId,
    role: 'work',
    memberKey: null,
    hostId: 'local',
    surface: 'chat',
    agent: 'claude',
    model: 'sonnet',
    family: 'claude',
    castReason: 'default',
    round: 1,
    relaunchOf: null,
    taintedAsAuthor: false,
    startedAt: NOW,
    endedAt
  }
}

function pendingTaskGraphState(): TaskGraphRunState {
  return {
    tasks: [],
    revision: 1,
    amendments: [],
    records: {},
    greenByMember: {},
    integrationHeadByMember: {},
    gates: [],
    checkpoints: [],
    approval: 'pending',
    mainTreePaused: false
  }
}

function makeWorkstream(
  stageOverrides: Partial<PipelineStage> = {},
  stateOverrides: Partial<StageRunState> = {}
): Workstream {
  const stage1 = makeStage(stageOverrides)
  const stage2 = makeStage({ id: 'stage-2', name: 'Stage 2' })
  const run: PipelineRun = {
    id: 'prun_1',
    pipelineId: 'feature',
    definition: {
      id: 'feature',
      name: 'Feature',
      description: '',
      defaultFor: ['task'],
      stages: [stage1, stage2]
    },
    status: 'running',
    currentStageId: 'stage-1',
    stages: {
      'stage-1': makeStageState('stage-1', stateOverrides),
      'stage-2': makeStageState('stage-2', { status: 'waiting', round: 0, openedAt: null })
    },
    orchestratorUnresponsiveSince: null,
    rewakeSentAt: null,
    appliedAt: NOW,
    updatedAt: NOW
  }
  return {
    id: 'ws_1',
    schemaVersion: 1,
    name: 'Test workstream',
    slug: 'test-workstream',
    ownerHostId: 'local',
    createdAt: NOW,
    updatedAt: NOW,
    archivedAt: null,
    tracker: null,
    branchBase: 'main',
    settings: { workerCap: 4, defaultWorkerAgent: 'claude', liaisonEnabled: false },
    home: { hostId: 'local', workspaceKey: 'folder:ws_1', folderPath: '/tmp/ws_1' },
    orchestrator: {
      agent: 'claude',
      model: null,
      agentSessionId: 'orch_1',
      providerSessionId: null,
      state: 'running',
      restarts: []
    },
    runId: 'run_1',
    members: [],
    todos: [],
    activity: [],
    pipelineRun: run
  }
}

function makeDecision(kind: StageDecisionKind, overrides: Partial<Decision> = {}): Decision {
  return {
    id: 'dec_1',
    number: 1,
    question: 'Stage decision?',
    options: optionsForStageDecision(kind),
    presented: null,
    refs: { todoIds: [], workerSessionIds: ['sess_1'] },
    floor: null,
    source: { kind: 'pipeline', workerSessionId: null, requestId: 'pipeline:1' },
    state: 'waiting-on-you',
    askId: null,
    batchId: null,
    sentAt: null,
    settlement: null,
    history: [],
    retired: false,
    createdAt: NOW,
    updatedAt: NOW,
    stage: {
      kind,
      pipelineRunId: 'prun_1',
      stageId: 'stage-1',
      round: 1,
      sessionId: 'sess_1',
      skill: null,
      degradedFrom: [],
      memberKeys: []
    },
    ...overrides
  }
}

describe('optionsForStageDecision', () => {
  it('provides expected option ids for every stage decision kind', () => {
    expect(optionsForStageDecision('stage-approval').map((o) => o.id)).toEqual([
      'approve',
      'send-back'
    ])
    expect(optionsForStageDecision('handoff-approval').map((o) => o.id)).toEqual([
      'approve',
      'send-back'
    ])
    expect(optionsForStageDecision('round-cap').map((o) => o.id)).toEqual([
      'more-rounds',
      'accept',
      'stop'
    ])
    expect(optionsForStageDecision('attempts-exhausted').map((o) => o.id)).toEqual([
      'keep-trying',
      'skip',
      'stop'
    ])
    expect(optionsForStageDecision('check-errors').map((o) => o.id)).toEqual([
      'retry',
      'skip',
      'stop'
    ])
    expect(optionsForStageDecision('relaunches-exhausted').map((o) => o.id)).toEqual([
      'allow-more',
      'skip',
      'stop'
    ])
    expect(optionsForStageDecision('stage-skip').map((o) => o.id)).toEqual(['skip', 'keep'])
    expect(optionsForStageDecision('graph-approval').map((o) => o.id)).toEqual(['approve', 'stop'])
    expect(optionsForStageDecision('stage-stalled').map((o) => o.id)).toEqual([
      'retry',
      'drop',
      'stop'
    ])
    expect(optionsForStageDecision('missing-skill').map((o) => o.id)).toEqual([
      'retry',
      'prompt-only',
      'stop'
    ])
    expect(optionsForStageDecision('stuck-hard-limit').map((o) => o.id)).toEqual([
      'continue',
      'relaunch',
      'skip',
      'stop'
    ])

    const flat = [
      { id: 'allow:claude', label: 'Allow Claude' },
      { id: 'stop', label: 'Stop' }
    ]
    expect(optionsForStageDecision('cast-fallback', { flatOptions: flat })).toEqual(flat)
    expect(optionsForStageDecision('unanswered-question', { flatOptions: flat })).toEqual(flat)
  })
})

describe('applyStageDecisionOutcome', () => {
  it('handles stage-approval approve and send-back', () => {
    const wsApprove = makeWorkstream(
      { gate: { kind: 'approval' } },
      {
        status: 'waiting-on-you',
        sessions: [makeSession('sess_1'), makeSession('sess_ended', NOW)]
      }
    )
    const resApprove = applyStageDecisionOutcome(
      wsApprove,
      makeDecision('stage-approval'),
      { optionId: 'approve', text: null },
      'user',
      LATER
    )
    expect(resApprove.openNextStageAfterStageId).toBe('stage-1')
    expect(resApprove.stopSessionIds).toEqual(['sess_1'])
    expect(wsApprove.pipelineRun?.stages['stage-1'].status).toBe('passed')
    expect(wsApprove.pipelineRun?.stages['stage-1'].passedBy).toBe('approved')
    expect(wsApprove.pipelineRun?.stages['stage-1'].sessions[0]?.endedAt).toBe(LATER)
    expect(wsApprove.pipelineRun?.stages['stage-1'].sessions[1]?.endedAt).toBe(NOW)
    const wsSendBack = makeWorkstream({ gate: { kind: 'approval' } }, { status: 'waiting-on-you' })
    const resSendBack = applyStageDecisionOutcome(
      wsSendBack,
      makeDecision('stage-approval'),
      { optionId: 'send-back', text: 'Need edge cases' },
      'user',
      LATER
    )
    expect(resSendBack.openNextStageAfterStageId).toBeNull()
    expect(resSendBack.notifyOrchestratorText).toBe('Need edge cases')
    expect(wsSendBack.pipelineRun?.stages['stage-1'].status).toBe('open')
  })

  it('settles graph-approval and stage-stalled without moving the stage', () => {
    const ws = makeWorkstream({}, { status: 'open' })
    const approved = applyStageDecisionOutcome(
      ws,
      makeDecision('graph-approval'),
      { optionId: 'approve', text: null },
      'user',
      LATER
    )
    expect(approved.applied).toBe(true)
    expect(ws.pipelineRun?.stages['stage-1'].taskGraph).toBeUndefined()
    const wsGraph = makeWorkstream({}, { status: 'open', taskGraph: pendingTaskGraphState() })
    applyStageDecisionOutcome(
      wsGraph,
      makeDecision('graph-approval'),
      { optionId: 'approve', text: null },
      'user',
      LATER
    )
    expect(wsGraph.pipelineRun?.stages['stage-1'].taskGraph?.approval).toBe('approved')
    expect(approved.openNextStageAfterStageId).toBeNull()
    expect(approved.signals).toEqual(['stage-decision-settled'])
    expect(ws.pipelineRun?.status).toBe('running')

    for (const optionId of ['retry', 'drop']) {
      const wsStalled = makeWorkstream({}, { status: 'open' })
      const stalled = applyStageDecisionOutcome(
        wsStalled,
        makeDecision('stage-stalled'),
        { optionId, text: null },
        'user',
        LATER
      )
      expect(stalled.applied).toBe(true)
      expect(stalled.openNextStageAfterStageId).toBeNull()
      expect(wsStalled.pipelineRun?.stages['stage-1'].status).toBe('open')
    }

    const wsStop = makeWorkstream({}, { status: 'open' })
    const stopped = applyStageDecisionOutcome(
      wsStop,
      makeDecision('stage-stalled'),
      { optionId: 'stop', text: null },
      'user',
      LATER
    )
    expect(wsStop.pipelineRun?.status).toBe('stopped')
    expect(stopped.signals).toContain('pipeline-stopped')
  })

  it('handles handoff-approval approve and send-back', () => {
    const ws = makeWorkstream({}, { status: 'waiting-on-you', sessions: [makeSession('sess_1')] })
    const res = applyStageDecisionOutcome(
      ws,
      makeDecision('handoff-approval'),
      { optionId: 'approve', text: null },
      'user',
      LATER
    )
    expect(res.openNextStageAfterStageId).toBe('stage-1')
    expect(res.stopSessionIds).toEqual(['sess_1'])
    expect(ws.pipelineRun?.stages['stage-1'].sessions[0]?.endedAt).toBe(LATER)
    expect(ws.pipelineRun?.stages['stage-1'].status).toBe('passed')
    const wsBack = makeWorkstream({}, { status: 'waiting-on-you' })
    const resBack = applyStageDecisionOutcome(
      wsBack,
      makeDecision('handoff-approval'),
      { optionId: 'send-back', text: null },
      'user',
      LATER
    )
    expect(resBack.openNextStageAfterStageId).toBeNull()
    expect(wsBack.pipelineRun?.stages['stage-1'].status).toBe('open')
  })

  it('handles round-cap more-rounds, accept, and stop', () => {
    const wsMore = makeWorkstream(
      { rounds: { mode: 'check-then-fix', max: 3, stopOnNoProgress: true } },
      { status: 'in-round', extraRounds: 0 }
    )
    applyStageDecisionOutcome(
      wsMore,
      makeDecision('round-cap'),
      { optionId: 'more-rounds', text: null },
      'user',
      LATER
    )
    expect(wsMore.pipelineRun?.stages['stage-1'].extraRounds).toBe(1)

    const wsAccept = makeWorkstream(
      { rounds: { mode: 'check-then-fix', max: 3, stopOnNoProgress: true } },
      { status: 'in-round', sessions: [makeSession('sess_1')] }
    )
    const resAccept = applyStageDecisionOutcome(
      wsAccept,
      makeDecision('round-cap'),
      { optionId: 'accept', text: null },
      'liaison',
      LATER
    )
    expect(resAccept.openNextStageAfterStageId).toBe('stage-1')
    expect(resAccept.stopSessionIds).toEqual(['sess_1'])
    expect(wsAccept.pipelineRun?.stages['stage-1'].sessions[0]?.endedAt).toBe(LATER)
    expect(wsAccept.pipelineRun?.stages['stage-1'].status).toBe('passed')
    expect(wsAccept.pipelineRun?.stages['stage-1'].passedBy).toBe('accepted')
  })

  it('handles attempts-exhausted keep-trying, check-errors retry, and relaunches-exhausted allow-more', () => {
    const wsAttempts = makeWorkstream({}, { attempts: 3, extraAttempts: 0 })
    applyStageDecisionOutcome(
      wsAttempts,
      makeDecision('attempts-exhausted'),
      { optionId: 'keep-trying', text: null },
      'user',
      LATER
    )
    expect(wsAttempts.pipelineRun?.stages['stage-1'].extraAttempts).toBe(3)

    const wsErrors = makeWorkstream({}, { consecutiveCheckErrors: 3 })
    applyStageDecisionOutcome(
      wsErrors,
      makeDecision('check-errors'),
      { optionId: 'retry', text: null },
      'user',
      LATER
    )
    expect(wsErrors.pipelineRun?.stages['stage-1'].consecutiveCheckErrors).toBe(0)

    const wsRelaunch = makeWorkstream({}, { relaunches: 2, extraRelaunches: 0 })
    applyStageDecisionOutcome(
      wsRelaunch,
      makeDecision('relaunches-exhausted'),
      { optionId: 'allow-more', text: null },
      'user',
      LATER
    )
    expect(wsRelaunch.pipelineRun?.stages['stage-1'].extraRelaunches).toBe(2)
  })

  it('handles stage-skip skip (by liaison or user) and keep', () => {
    const wsSkip = makeWorkstream({}, { status: 'open', sessions: [makeSession('sess_1')] })
    const resSkip = applyStageDecisionOutcome(
      wsSkip,
      makeDecision('stage-skip'),
      { optionId: 'skip', text: 'Docs only' },
      'liaison',
      LATER
    )
    expect(resSkip.openNextStageAfterStageId).toBe('stage-1')
    expect(resSkip.stopSessionIds).toEqual(['sess_1'])
    expect(wsSkip.pipelineRun?.stages['stage-1'].sessions[0]?.endedAt).toBe(LATER)
    expect(wsSkip.pipelineRun?.stages['stage-1'].status).toBe('skipped')
    expect(wsSkip.pipelineRun?.stages['stage-1'].skippedBy).toBe('liaison')
    expect(wsSkip.pipelineRun?.stages['stage-1'].skipReason).toBe('Docs only')
    const wsKeep = makeWorkstream({}, { status: 'waiting-on-you' })
    const resKeep = applyStageDecisionOutcome(
      wsKeep,
      makeDecision('stage-skip'),
      { optionId: 'keep', text: null },
      'user',
      LATER
    )
    expect(resKeep.openNextStageAfterStageId).toBeNull()
    expect(wsKeep.pipelineRun?.stages['stage-1'].status).toBe('open')
    expect(resKeep.notifyOrchestratorText).toBeTruthy()
  })

  it('handles cast-fallback allow:<agent> and relax on check/work/fix roles', () => {
    const wsAllow = makeWorkstream({
      rounds: { mode: 'check-then-fix', max: 3, stopOnNoProgress: true }
    })
    applyStageDecisionOutcome(
      wsAllow,
      makeDecision('cast-fallback'),
      { optionId: 'allow:claude', text: null },
      'user',
      LATER
    )
    expect(wsAllow.pipelineRun?.stages['stage-1'].castOverrides.check).toEqual({
      selector: { kind: 'agent', agent: 'claude' },
      decisionId: 'dec_1'
    })

    const wsRelax = makeWorkstream({})
    applyStageDecisionOutcome(
      wsRelax,
      makeDecision('cast-fallback'),
      { optionId: 'relax', text: null },
      'user',
      LATER
    )
    expect(wsRelax.pipelineRun?.stages['stage-1'].castOverrides.work).toEqual({
      selector: { kind: 'relax' },
      decisionId: 'dec_1'
    })
  })

  it('handles missing-skill retry and prompt-only', () => {
    const wsRetry = makeWorkstream({}, {})
    const resRetry = applyStageDecisionOutcome(
      wsRetry,
      makeDecision('missing-skill'),
      { optionId: 'retry', text: null },
      'user',
      LATER
    )
    expect(wsRetry.pipelineRun?.stages['stage-1'].allowPromptOnly).toBe(false)
    expect(resRetry.notifyOrchestratorText).toBeTruthy()

    const wsPromptOnly = makeWorkstream({}, {})
    applyStageDecisionOutcome(
      wsPromptOnly,
      makeDecision('missing-skill'),
      { optionId: 'prompt-only', text: null },
      'user',
      LATER
    )
    expect(wsPromptOnly.pipelineRun?.stages['stage-1'].allowPromptOnly).toBe(true)
  })

  it('handles stuck-hard-limit continue and relaunch, unanswered-question, and common stop', () => {
    const wsContinue = makeWorkstream({}, {})
    const resContinue = applyStageDecisionOutcome(
      wsContinue,
      makeDecision('stuck-hard-limit'),
      { optionId: 'continue', text: null },
      'user',
      LATER
    )
    expect(resContinue.resetTimersForSessionId).toBe('sess_1')

    const wsRelaunch = makeWorkstream({}, {})
    const resRelaunch = applyStageDecisionOutcome(
      wsRelaunch,
      makeDecision('stuck-hard-limit'),
      { optionId: 'relaunch', text: null },
      'user',
      LATER
    )
    expect(resRelaunch.stopSessionIds).toEqual(['sess_1'])
    expect(resRelaunch.relaunchSessionId).toBe('sess_1')

    const wsQuestion = makeWorkstream({}, { status: 'open' })
    const resQuestion = applyStageDecisionOutcome(
      wsQuestion,
      makeDecision('unanswered-question'),
      { optionId: null, text: 'Yes, update snapshot' },
      'user',
      LATER
    )
    expect(resQuestion.forwardAnswerToWorkerSessionId).toBe('sess_1')
    expect(wsQuestion.pipelineRun?.stages['stage-1'].status).toBe('open')

    const wsStop = makeWorkstream(
      {},
      {
        sessions: [
          {
            sessionId: 'sess_live',
            role: 'work',
            memberKey: null,
            hostId: 'local',
            surface: 'chat',
            agent: 'claude',
            model: 'sonnet',
            family: 'claude',
            castReason: 'default',
            round: 1,
            relaunchOf: null,
            taintedAsAuthor: false,
            startedAt: NOW,
            endedAt: null
          }
        ]
      }
    )
    const resStop = applyStageDecisionOutcome(
      wsStop,
      makeDecision('attempts-exhausted'),
      { optionId: 'stop', text: null },
      'user',
      LATER
    )
    expect(wsStop.pipelineRun?.status).toBe('stopped')
    expect(resStop.stopSessionIds).toEqual(['sess_live'])
    expect(resStop.withdrawOtherRunDecisions).toBe(true)
    expect(resStop.signals).toContain('pipeline-stopped')
  })
})
