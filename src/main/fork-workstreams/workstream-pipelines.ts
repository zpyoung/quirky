import type {
  StageAdvanceResult,
  StageLaunchResult,
  StageView,
  WorkstreamPipelineApplyParams,
  WorkstreamPipelineSwitchParams,
  WorkstreamStageAdvanceParams,
  WorkstreamStageHandoffParams,
  WorkstreamStageLaunchParams,
  WorkstreamStageShowParams,
  WorkstreamStageSkipRequestParams,
  WorkstreamStageSkipRequestResult,
  WorkstreamStageVerdictParams
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type {
  Decision,
  DecisionSettlement
} from '../../shared/fork-workstreams/workstream-decision-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import { requestAdvance } from './pipeline-advance-ops'
import { applyPipeline, showStage, switchPipeline } from './pipeline-apply-ops'
import {
  resolveWorkstreamIdForCaller as resolveCallerWorkstreamId,
  type PipelineEffect,
  type PipelineRuntimeContext,
  type WorkstreamPipelinesDeps
} from './pipeline-context'
import {
  defaultFileExists,
  defaultReadGitChangedFiles,
  defaultReadGitDiffNumstat,
  defaultReadGitDirty,
  defaultReadGitHead,
  defaultReadTreeFingerprint,
  defaultRunShellSkipCondition
} from './pipeline-git-readers'
import { launchSession } from './pipeline-launch-ops'
import { advanceAfterStage } from './pipeline-open-ops'
import { reconcilePipelinesOnStart } from './pipeline-reconcile'
import {
  applyReopenInDraft,
  applySettlementInDraft,
  requestSkip,
  runEffects
} from './pipeline-settlement-ops'
import type { PipelineCaller } from './pipeline-stage-helpers'
import { recordVerdict, writeHandoff } from './pipeline-verdict-ops'
import { vetoRuling } from './lens-round'
import { submitFixPacketsForStage, type SubmitFixPacketsParams } from './stage-kind-fix-plan'
import { resumeStageKind } from './stage-kind-open'
import {
  amendTaskGraphAndRun,
  recordLensReportAndRun,
  recordReworkAndRun,
  relaunchLensAndRun,
  submitRulingsAndRun,
  submitTaskGraphAndRun,
  taskActionAndRun,
  type AmendTaskGraphParams,
  type RecordLensReportParams,
  type RecordReworkParams,
  type RelaunchLensParams,
  type SubmitRulingsParams,
  type SubmitTaskGraphParams,
  type TaskActionParams,
  type VetoRulingParams
} from './stage-kind-ops'
import { scheduleScopedWorkerReturn } from './review-stage-fix-schedule'
import { settleStageKindWork } from './stage-kind-runtime'
import type { UserAnswer } from './workstream-decision-records'
import type { WorkstreamStageHooks } from './workstream-decisions'

export type { PipelineEffect, WorkstreamPipelinesDeps } from './pipeline-context'

export class WorkstreamPipelines {
  private readonly ctx: PipelineRuntimeContext

  constructor(private readonly deps: WorkstreamPipelinesDeps) {
    this.ctx = {
      deps,
      inFlightAdvances: new Set<string>(),
      roundStartHeadByRoundKey: new Map<string, Record<string, string>>(),
      checkStartHeadBySession: new Map<string, Record<string, string>>(),
      now: deps.now ?? Date.now,
      readGitHead: deps.readGitHead ?? defaultReadGitHead,
      readGitDirty: deps.readGitDirty ?? defaultReadGitDirty,
      readTreeFingerprint: deps.readTreeFingerprint ?? defaultReadTreeFingerprint,
      readGitDiffNumstat: deps.readGitDiffNumstat ?? defaultReadGitDiffNumstat,
      readGitChangedFiles: deps.readGitChangedFiles ?? defaultReadGitChangedFiles,
      runShellSkipCondition: deps.runShellSkipCondition ?? defaultRunShellSkipCondition,
      fileExists: deps.fileExists ?? defaultFileExists
    }
  }

  async start(): Promise<void> {
    await reconcilePipelinesOnStart({
      workstreams: this.deps.workstreams,
      resolveLocalWorkspace: this.deps.resolveLocalWorkspace,
      stopSession: this.deps.stopSession,
      filePipelineDecision: (workstreamId, params) =>
        this.deps.decisions.fileForPipeline(workstreamId, params),
      advanceAfterStage: (workstreamId, stageId) =>
        advanceAfterStage(this.ctx, workstreamId, stageId),
      gitRestoreOverlay: this.deps.gitRestoreOverlay,
      gitRemoveTempWorktree: this.deps.gitRemoveTempWorktree,
      gitWorktreePrune: this.deps.gitWorktreePrune,
      onSessionStopped: this.deps.onSessionStopped,
      resumeStage: (workstreamId, stageId) => resumeStageKind(this.ctx, workstreamId, stageId),
      now: this.ctx.now
    })
  }

  async apply(
    id: string,
    params: Omit<WorkstreamPipelineApplyParams, 'id'>,
    caller: PipelineCaller
  ): Promise<Workstream> {
    return applyPipeline(this.ctx, id, params, caller)
  }

  async switchPipeline(
    id: string,
    params: Omit<WorkstreamPipelineSwitchParams, 'id'>,
    caller: PipelineCaller
  ): Promise<Workstream> {
    return switchPipeline(this.ctx, id, params, caller)
  }

  showStage(
    id: string | undefined,
    params: Omit<WorkstreamStageShowParams, 'id'>,
    caller: PipelineCaller
  ): StageView {
    return showStage(this.ctx, id, params, caller)
  }

  async launchSession(
    id: string | undefined,
    params: Omit<WorkstreamStageLaunchParams, 'id'>,
    caller: PipelineCaller
  ): Promise<StageLaunchResult> {
    return launchSession(this.ctx, id, params, caller)
  }

  async writeHandoff(
    id: string | undefined,
    params: Omit<WorkstreamStageHandoffParams, 'id'>,
    caller: PipelineCaller
  ): Promise<Workstream> {
    return writeHandoff(this.ctx, id, params, caller)
  }

  async recordVerdict(
    id: string | undefined,
    params: Omit<WorkstreamStageVerdictParams, 'id'>,
    caller: PipelineCaller
  ): Promise<Workstream> {
    return recordVerdict(this.ctx, id, params, caller)
  }

  async requestAdvance(
    id: string | undefined,
    params: Omit<WorkstreamStageAdvanceParams, 'id'>,
    caller: PipelineCaller
  ): Promise<StageAdvanceResult> {
    return requestAdvance(this.ctx, id, params, caller)
  }

  async requestSkip(
    id: string | undefined,
    params: Omit<WorkstreamStageSkipRequestParams, 'id'>,
    caller: PipelineCaller
  ): Promise<WorkstreamStageSkipRequestResult> {
    return requestSkip(this.ctx, id, params, caller)
  }

  async submitTaskGraph(
    id: string | undefined,
    params: SubmitTaskGraphParams,
    caller: PipelineCaller
  ): Promise<Workstream> {
    return submitTaskGraphAndRun(this.ctx, id, params, caller)
  }

  async amendTaskGraph(
    id: string | undefined,
    params: AmendTaskGraphParams,
    caller: PipelineCaller
  ): Promise<Workstream> {
    return amendTaskGraphAndRun(this.ctx, id, params, caller)
  }

  async taskAction(
    id: string | undefined,
    params: TaskActionParams,
    caller: PipelineCaller
  ): Promise<Workstream> {
    return taskActionAndRun(this.ctx, id, params, caller)
  }

  async recordRework(
    id: string | undefined,
    params: RecordReworkParams,
    caller: PipelineCaller
  ): Promise<Workstream> {
    return recordReworkAndRun(this.ctx, id, params, caller)
  }

  async recordLensReport(
    id: string | undefined,
    params: RecordLensReportParams,
    caller: PipelineCaller
  ): Promise<Workstream> {
    return recordLensReportAndRun(this.ctx, id, params, caller)
  }

  async relaunchLens(
    id: string | undefined,
    params: RelaunchLensParams,
    caller: PipelineCaller
  ): Promise<Workstream> {
    return relaunchLensAndRun(this.ctx, id, params, caller)
  }

  async submitRulings(
    id: string | undefined,
    params: SubmitRulingsParams,
    caller: PipelineCaller
  ): Promise<Workstream> {
    return submitRulingsAndRun(this.ctx, id, params, caller)
  }

  async submitFixPackets(
    id: string | undefined,
    params: SubmitFixPacketsParams,
    caller: PipelineCaller
  ): Promise<Workstream> {
    return submitFixPacketsForStage(this.ctx, id, params, caller)
  }

  async vetoRuling(
    id: string,
    params: VetoRulingParams,
    caller: PipelineCaller
  ): Promise<Workstream> {
    return vetoRuling(this.ctx, id, params, caller)
  }

  /** A task-graph or review-fix worker session ended or finished a turn; schedules the pass that audits it. */
  onScopedWorkerReturned(workstreamId: string, stageId: string, sessionId: string): void {
    scheduleScopedWorkerReturn(this.ctx, workstreamId, stageId, sessionId)
  }

  /** Resolves once the passes and evaluations the stage kinds started in the background are done. */
  async settleStageWork(): Promise<void> {
    return settleStageKindWork(this.ctx)
  }

  applySettlementInDraft(
    draft: Workstream,
    decision: Decision,
    choice: UserAnswer,
    at: string
  ): PipelineEffect[] {
    return applySettlementInDraft(draft, decision, choice, at)
  }

  applyReopenInDraft(
    draft: Workstream,
    decision: Decision,
    previous: DecisionSettlement,
    corrected: UserAnswer,
    at: string
  ): PipelineEffect[] {
    return applyReopenInDraft(draft, decision, previous, corrected, at)
  }

  async runEffects(workstreamId: string, effects: PipelineEffect[]): Promise<void> {
    return runEffects(this.ctx, workstreamId, effects)
  }

  stageHooks(): WorkstreamStageHooks<PipelineEffect> {
    return {
      onSettled: (draft, decision, choice, at) =>
        this.applySettlementInDraft(draft, decision, choice, at),
      onReopened: (draft, decision, previous, corrected, at) =>
        this.applyReopenInDraft(draft, decision, previous, corrected, at),
      runEffects: (workstreamId, effects) => this.runEffects(workstreamId, effects)
    }
  }

  /** Resolves an active workstream id for any bound stage session when `id` is omitted (async variant). */
  async resolveWorkstreamIdForCaller(
    id: string | undefined,
    caller: PipelineCaller
  ): Promise<string> {
    return resolveCallerWorkstreamId(this.ctx, id, caller)
  }
}
