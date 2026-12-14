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
import {
  applyPipeline,
  showStage,
  switchPipeline,
  type ApplyPipelineOptions
} from './pipeline-apply-ops'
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
      now: this.ctx.now
    })
  }

  /** `options.pinnedDefinition` is for host code only; the RPC methods never pass it. */
  async apply(
    id: string,
    params: Omit<WorkstreamPipelineApplyParams, 'id'>,
    caller: PipelineCaller,
    options?: ApplyPipelineOptions
  ): Promise<Workstream> {
    return applyPipeline(this.ctx, id, params, caller, options)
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
