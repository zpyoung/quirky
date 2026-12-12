import type {
  Finding,
  LensReport,
  LensRoundRecord,
  LensSpec,
  TaskRunRecord
} from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import type { PipelineStage } from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { PipelineRuntimeContext } from './pipeline-context'
import { type createHarness, makeStage, MEMBER_API } from './pipeline-test-harness'
import { createEmptyStageState } from './pipeline-stage-helpers'
import { recordLensReport, startLensRound, type StartLensRoundInput } from './lens-round'

export type Harness = ReturnType<typeof createHarness>

export const LENSES: LensSpec[] = [
  {
    id: 'correctness',
    name: 'Correctness',
    skill: null,
    prompt: 'Hunt for logic bugs.',
    cast: null,
    idPrefix: 'C'
  },
  {
    id: 'safety',
    name: 'Safety',
    skill: null,
    prompt: 'Hunt for unsafe behavior.',
    cast: null,
    idPrefix: 'S'
  }
]

export const RUN_ID = 'run_p1'
export const NOW = '2026-12-11T00:00:00.000Z'

function reviewStage(): PipelineStage {
  return makeStage({
    id: 'review',
    name: 'Review',
    kind: 'review',
    review: {
      lenses: LENSES,
      threshold: 'LOW',
      roundCap: 5,
      closureRounds: true,
      entryGate: { command: null, ci: null, timeoutSeconds: 600 },
      fixers: { cast: null, width: 4 }
    }
  })
}

function taskGraphStage(): PipelineStage {
  return makeStage({
    id: 'graph',
    name: 'Graph',
    kind: 'task-graph',
    taskGraph: {
      width: 4,
      requireGraphApproval: false,
      implementerCast: null,
      gate: {
        build: null,
        targetedTest: null,
        testGlob: null,
        fullSuite: { command: 'pnpm test', ci: null, timeoutSeconds: 600 },
        mergeGateCi: null,
        timeoutSeconds: 600
      },
      checkpoints: { enabled: true, maxOpen: 2, lenses: LENSES }
    }
  })
}

/** Seeds a running pipeline whose current stage is a review stage or a task-graph stage with checkpoints. */
export async function seedRun(
  h: Harness,
  options: { kind?: 'review' | 'task-graph'; checkpointIds?: string[] } = {}
): Promise<void> {
  const kind = options.kind ?? 'review'
  const stage = kind === 'review' ? reviewStage() : taskGraphStage()
  await h.mutateWorkstream((draft) => {
    const state = createEmptyStageState(stage.id)
    state.status = 'open'
    if (kind === 'review') {
      state.review = {
        entryGate: null,
        rounds: [],
        gates: [],
        greenByMember: {},
        integrationHeadByMember: {},
        stageStartByMember: {}
      }
    } else {
      state.taskGraph = {
        tasks: [],
        revision: 1,
        amendments: [],
        records: {},
        greenByMember: {},
        integrationHeadByMember: {},
        gates: [],
        checkpoints: (options.checkpointIds ?? ['cp1']).map((id) => ({
          id,
          base: 'a',
          head: 'b',
          covers: [],
          holds: [],
          status: 'reviewing',
          round: null
        })),
        approval: 'not-required',
        mainTreePaused: false
      }
    }
    draft.pipelineRun = {
      id: RUN_ID,
      pipelineId: 'p',
      definition: { id: 'p', name: 'P', description: '', defaultFor: [], stages: [stage] },
      status: 'running',
      currentStageId: stage.id,
      stages: { [stage.id]: state },
      orchestratorUnresponsiveSince: null,
      rewakeSentAt: null,
      appliedAt: NOW,
      updatedAt: NOW
    }
    draft.authorship = {
      [MEMBER_API]: [
        {
          sessionId: 'claude_work_0',
          agent: 'claude',
          model: 'claude-sonnet-4-5',
          family: 'claude',
          attributed: true,
          recordedAt: NOW
        }
      ]
    }
  })
}

export function runtimeCtx(h: Harness): PipelineRuntimeContext {
  return h.pipelines['ctx']
}

export function startInput(h: Harness, overrides: Partial<StartLensRoundInput> = {}) {
  const ws = h.getWorkstream()
  const stageId = ws.pipelineRun!.currentStageId!
  const input: StartLensRoundInput = {
    wsId: ws.id,
    stageId,
    lenses: LENSES,
    round: 1,
    mode: 'full',
    rangeBase: 'base_sha',
    rangeHead: 'head_sha',
    depth: 'deep',
    criteria: 'CRITERIA: every endpoint validates input.',
    owner: 'review',
    member: ws.members[0]!,
    memberPath: h.apiDir,
    persist: (state, record) => {
      state.review?.rounds.push(record)
    },
    ...overrides
  }
  return input
}

export function startRound(
  h: Harness,
  overrides: Partial<StartLensRoundInput> = {}
): Promise<LensRoundRecord> {
  return startLensRound(runtimeCtx(h), startInput(h, overrides))
}

export function makeFinding(id: string, lensId: string, overrides: Partial<Finding> = {}): Finding {
  return {
    id,
    lensId,
    title: `Problem ${id}`,
    detail: `Detail for ${id}`,
    severity: 'HIGH',
    confidence: 'HIGH',
    category: 'logic',
    location: 'src/a.ts:10',
    evidence: ['trace'],
    ...overrides
  }
}

export function makeReport(
  lensId: string,
  sessionId: string,
  findings: Finding[] = [],
  overrides: Partial<LensReport> = {}
): LensReport {
  return {
    lensId,
    sessionId,
    status: 'reported',
    findings,
    suppressedCount: 0,
    contestedCount: 0,
    advisoryCount: 0,
    ...overrides
  }
}

export function currentRoundOf(h: Harness): LensRoundRecord {
  const state = h.getWorkstream().pipelineRun!.stages['review']!
  return state.review!.rounds.at(-1)!
}

export function sessionOf(h: Harness, lensId: string): string {
  return currentRoundOf(h).lenses[lensId]!.sessionId!
}

/** Has the lens report from its own bound session. */
export function reportFor(h: Harness, lensId: string, report: Partial<LensReport> = {}) {
  const sessionId = sessionOf(h, lensId)
  return recordLensReport(
    runtimeCtx(h),
    undefined,
    { report: { ...makeReport(lensId, sessionId), ...report } },
    { agentSessionId: sessionId }
  )
}

export function signalKinds(h: Harness): string[] {
  return h.signals.filter((s) => s.target === 'orchestrator').map((s) => s.signal.kind)
}

/** Starts a round and has both lenses report one finding each (C1, S1). */
export async function reportedRound(h: Harness): Promise<void> {
  await startRound(h)
  await reportFor(h, 'correctness', { findings: [makeFinding('C1', 'correctness')] })
  await reportFor(h, 'safety', {
    findings: [makeFinding('S1', 'safety', { severity: 'MEDIUM', location: 'src/b.ts:2' })]
  })
}

export function runningRecord(taskId: string): TaskRunRecord {
  return {
    status: 'running',
    attempt: 1,
    base: 'green1',
    headAtDispatch: 'green1',
    worktreePath: `/tmp/${taskId}`,
    branch: `quirky/ws/${taskId}`,
    sessionId: `fix_${taskId}`,
    treeHash: null,
    commit: null,
    mergeCommit: null,
    heldBy: [],
    stopReason: null,
    reworkRulings: [],
    waitingForSlotSince: null,
    degraded: null
  }
}
