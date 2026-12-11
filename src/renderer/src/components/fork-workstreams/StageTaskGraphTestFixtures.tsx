import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type {
  Finding,
  FixPacketRecord,
  LedgerEntry,
  LensRoundLensState,
  LensRoundRecord,
  LensSpec,
  ReviewStageConfig,
  Ruling,
  Severity,
  TaskGraphStageConfig,
  TaskRunRecord,
  TaskSpec,
  TaskStatus
} from '../../../../shared/fork-workstreams/pipeline-stage-kinds-types'
import type {
  PipelineRun,
  PipelineStage,
  StageRunState
} from '../../../../shared/fork-workstreams/workstream-pipeline-types'
import type { Decision } from '../../../../shared/fork-workstreams/workstream-decision-types'
import type { WorkstreamStageSummary } from '@/fork-workstreams/workstream-selectors'

const mountedRoots: Root[] = []

/** Renders into a detached-from-test-concerns container; call `unmountAll` in afterEach. */
export function mountNode(node: React.JSX.Element): HTMLElement {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  mountedRoots.push(root)
  act(() => {
    root.render(node)
  })
  return container
}

export function unmountAll(): void {
  act(() => {
    for (const root of mountedRoots.splice(0)) {
      root.unmount()
    }
  })
  document.body.innerHTML = ''
}

export function makeStage(id: string, overrides: Partial<PipelineStage> = {}): PipelineStage {
  return {
    id,
    name: id,
    skill: null,
    prompt: null,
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
    required: true,
    limits: {
      softMinutes: 30,
      hardMinutes: 60,
      idleMinutes: 10,
      noProgressMinutes: 20,
      relaunches: 2
    },
    ...overrides
  }
}

export function makeState(stageId: string, overrides: Partial<StageRunState> = {}): StageRunState {
  return {
    stageId,
    status: 'in-round',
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
    openedAt: '2026-12-07T10:00:00.000Z',
    finishedAt: null,
    ...overrides
  }
}

export function makeSummary(stage: PipelineStage, state: StageRunState): WorkstreamStageSummary {
  const run: PipelineRun = {
    id: 'prun-1',
    pipelineId: 'sdd',
    definition: { id: 'sdd', name: 'SDD', description: '', defaultFor: [], stages: [stage] },
    status: 'running',
    currentStageId: stage.id,
    stages: { [stage.id]: state },
    orchestratorUnresponsiveSince: null,
    rewakeSentAt: null,
    appliedAt: '2026-12-07T09:00:00.000Z',
    updatedAt: '2026-12-07T10:00:00.000Z'
  }
  return { run, stage, state, index: 0, total: 1 }
}

export function makeLens(id: string, name: string, idPrefix: string): LensSpec {
  return { id, name, skill: null, prompt: null, cast: null, idPrefix }
}

export function makeTaskGraphConfig(width: number): TaskGraphStageConfig {
  return {
    width,
    requireGraphApproval: false,
    implementerCast: null,
    gate: {
      build: null,
      targetedTest: null,
      testGlob: null,
      fullSuite: { command: null, ci: null, timeoutSeconds: 600 },
      mergeGateCi: null,
      timeoutSeconds: 600
    },
    checkpoints: { enabled: true, maxOpen: 2, lenses: [] }
  }
}

export function makeReviewConfig(lenses: LensSpec[], roundCap: number): ReviewStageConfig {
  return {
    lenses,
    threshold: 'HIGH',
    roundCap,
    closureRounds: true,
    entryGate: { command: null, ci: null, timeoutSeconds: 600 },
    fixers: { cast: null, width: 2 }
  }
}

export function makeTask(id: string, overrides: Partial<TaskSpec> = {}): TaskSpec {
  return {
    id,
    title: `Task ${id}`,
    contract: '',
    acceptance: [],
    scopeFiles: [],
    memberKey: 'quirky',
    dependsOn: [],
    orderAfter: [],
    ...overrides
  }
}

export function makeRecord(overrides: Partial<TaskRunRecord> = {}): TaskRunRecord {
  return {
    status: 'pending',
    attempt: 0,
    base: null,
    headAtDispatch: null,
    worktreePath: null,
    branch: null,
    sessionId: null,
    treeHash: null,
    commit: null,
    mergeCommit: null,
    heldBy: [],
    stopReason: null,
    reworkRulings: [],
    waitingForSlotSince: null,
    degraded: null,
    ...overrides
  }
}

export function makeLensState(
  status: LensRoundLensState['status'],
  relaunches = 0
): LensRoundLensState {
  return { sessionId: null, status, relaunches, report: null }
}

export function makeRound(overrides: Partial<LensRoundRecord> = {}): LensRoundRecord {
  return {
    round: 1,
    mode: 'full',
    rangeBase: 'aaaaaaa1111',
    rangeHead: 'bbbbbbb2222',
    lenses: {},
    rulingsComplete: false,
    fixPackets: [],
    ...overrides
  }
}

export function makeFixPacket(
  id: string,
  findingIds: string[],
  status: TaskStatus = 'running'
): FixPacketRecord {
  return {
    id,
    findingIds,
    scopeFiles: ['src/a.ts'],
    acceptance: [],
    brief: '',
    memberKey: 'quirky',
    record: makeRecord({ status })
  }
}

export function makeLedgerEntry(
  id: string,
  severity: Severity,
  options: {
    lensId?: string
    ruling?: Partial<Ruling>
    firstRound?: number
    lastSeenRound?: number
    vetoedAt?: string
  } = {}
): LedgerEntry {
  const finding: Finding = {
    id,
    lensId: options.lensId ?? 'correctness',
    title: `Finding ${id}`,
    detail: '',
    severity,
    confidence: 'HIGH',
    category: 'bug',
    location: null,
    evidence: []
  }
  const ruling: Ruling | null = options.ruling
    ? {
        findingId: id,
        decision: 'accept',
        effectiveSeverity: null,
        reason: '',
        by: 'quirky',
        at: '2026-12-07T10:00:00.000Z',
        ...options.ruling
      }
    : null
  return {
    finding,
    ruling,
    stageId: 'review',
    origin: 'review',
    firstRound: options.firstRound ?? 1,
    lastSeenRound: options.lastSeenRound ?? 1,
    seenInRounds: [1],
    vetoedAt: options.vetoedAt ?? null
  }
}

export function makeStageDecision(
  stageId: string,
  kind: 'stage-stalled' | 'round-cap',
  state: Decision['state'] = 'waiting-on-you'
): Decision {
  return {
    id: `dec_${kind}_${state}`,
    number: 1,
    question: 'What now?',
    options: [],
    presented: null,
    refs: { todoIds: [], workerSessionIds: [] },
    floor: null,
    source: { kind: 'pipeline', workerSessionId: null, requestId: null },
    state,
    askId: null,
    batchId: null,
    sentAt: null,
    settlement: null,
    history: [],
    retired: false,
    createdAt: '2026-12-07T10:00:00.000Z',
    updatedAt: '2026-12-07T10:00:00.000Z',
    stage: {
      kind,
      pipelineRunId: 'prun-1',
      stageId,
      round: null,
      sessionId: null,
      skill: null,
      degradedFrom: [],
      memberKeys: []
    }
  }
}
