import type { ExecutionSnapshotStateResult } from '@quirky/plugin-sdk'
import type { RefereeProvider } from '@quirky/plugin-sdk/referee'
import type { ScopeEvent, ScopeLease, ScopeSnapshot } from '../contracts/workstreams-scope-v1'
import type { PipelineStage } from '../domain/pipeline-schema'
import type { GateExecutionPorts } from '../gates/gate-evaluator'
import { isAuthorVerdict } from '../gates/gate-member-results'
import { observeMembers } from '../gates/observed-stage-gate'
import { scopeGateExecution } from '../gates/scoped-gate-execution'
import type { DefinitionLibrary } from '../library/definition-library'
import type { ReportedFinding } from '../replay/reported-findings'
import type { SuppliedResource } from '../replay/run-evidence'
import { sha256Hex } from '../store/pipelines-db'
import type { EnabledAgentDescriptor, SkillAvailabilityLookup } from './cast-resolver'
import { noteDuplicateAnswer } from './duplicate-answers'
import type { PipelineRunRecord, StageSessionRole } from './run-state'
import type { PipelineRunStore } from './run-store'
import { commitAppliedPipelineRun, type PipelineApplyInput } from './pipeline-apply-commit'
import { releaseFailedPipelineStart } from './pipeline-startup'
import { observeAnsweredInputs } from './stage-answer-proof'
import { sendStageFiling } from './stage-decision-filing'
import { retireSeenApprovals } from './stage-proof'
import { commitStageVerdicts, type StageVerdictDeps } from './stage-verdicts'
import { stopPipelineRun } from './pipeline-stop'
import type { WorkstreamsScopePort } from './scope-port'
import type { StageHandoffSources } from './stage-handoff'
import { endedStageSession, wasReplaced } from './stage-handoff-late-results'
import { launchStageWorkerForRun, type StageLaunchResult } from './stage-launch'
import { unresolvedStageLaunch } from './stage-launch-intent'
import { confirmReportedStart } from './stage-launch-repeat'
import {
  advanceCurrentStage,
  type StageAdvanceInput,
  type StageAdvanceResult
} from './stage-advance'
import {
  applySettledDecisionToRun,
  finalizeTerminalRun,
  reportRunMilestone
} from './stage-transitions'

type ReviewedMember = {
  memberKey: string
  reviewedHeadOid: string | null
  unpinnedReason?: 'dirty' | 'unreadable'
}

/** A commit is reviewed only when the tree was read and held nothing uncommitted; null is a folder. */
function reviewedMember(
  memberKey: string,
  state: ExecutionSnapshotStateResult | null
): ReviewedMember {
  if (!state) {
    return { memberKey, reviewedHeadOid: null }
  }
  if (state.state === 'git' && state.dirty === false && state.headOid) {
    return { memberKey, reviewedHeadOid: state.headOid }
  }
  const unpinnedReason = state.state === 'git' && state.dirty ? 'dirty' : 'unreadable'
  return { memberKey, reviewedHeadOid: null, unpinnedReason }
}

export type PipelineEngineDeps = {
  runs: PipelineRunStore
  library: DefinitionLibrary
  scope: WorkstreamsScopePort
  gates: GateExecutionPorts
  checkScopeProject?: (projectKey: string, snapshot: ScopeSnapshot) => Promise<void>
  /** Absent sources count as no answer: a required input pauses the start, and advice is skipped. */
  handoffs?: StageHandoffSources
  /** Asked in place of the shared rules. None ships: no host contract offers a bounded model call. */
  refereeProvider?: RefereeProvider
  nowMs?: () => number
}

export class PipelineEngine {
  private readonly nowMs: () => number

  constructor(private readonly deps: PipelineEngineDeps) {
    this.nowMs = deps.nowMs ?? Date.now
  }

  private nowIso(): string {
    return new Date(this.nowMs()).toISOString()
  }

  /** Applies a pinned pipeline definition to an active Workstream scope. */
  async apply(projectKey: string, input: PipelineApplyInput): Promise<PipelineRunRecord> {
    const prior = this.deps.runs.getAppliedRun(projectKey, input.operationId)
    if (prior) {
      return prior
    }
    if (this.deps.runs.getActiveRunByScope(projectKey, input.scopeId)) {
      throw new Error('pipeline_already_active')
    }

    const rollback = this.deps.runs.getReceipt<ScopeLease>(
      projectKey,
      input.operationId,
      'engine.apply.rollback'
    )
    if (rollback?.result) {
      await releaseFailedPipelineStart(
        this.deps.scope,
        projectKey,
        input.operationId,
        rollback.result
      )
    }

    const storedDef = input.definition ?? this.deps.library.get(projectKey, input.pipelineId)
    if (!storedDef || !storedDef.valid || !storedDef.definition || storedDef.archivedAt !== null) {
      throw new Error('pipeline_invalid_or_not_found')
    }

    let snapshot: ScopeSnapshot
    let lease: NonNullable<PipelineRunRecord['lease']>
    if (input.preAcquired) {
      snapshot = input.preAcquired.snapshot
      lease = input.preAcquired.lease
    } else {
      const fetched = await this.deps.scope.get(projectKey, input.scopeId)
      if (!fetched.found) {
        throw new Error(`scope_${fetched.reason}`)
      }
      if (input.requireCoordinator && !fetched.snapshot.orchestratorSessionId) {
        throw new Error('scope_no_coordinator')
      }
      const acquireRequest = {
        mode: 'attach' as const,
        // a released acquisition receipt cannot be reused for a new startup attempt.
        operationId: `acq_${sha256Hex(rollback?.result ? `${input.operationId}:${rollback.result.leaseId}` : input.operationId).slice(0, 24)}`,
        scopeId: input.scopeId,
        expectedEpoch: fetched.snapshot.lifecycleEpoch,
        expectedMembershipRevision: fetched.snapshot.membershipRevision
      }
      let acquired: Awaited<ReturnType<WorkstreamsScopePort['acquire']>>
      try {
        acquired = await this.deps.scope.acquire(projectKey, acquireRequest)
      } catch (error) {
        // the provider may have kept a lease whose reply was lost; asking again returns it.
        const kept = await this.deps.scope.acquire(projectKey, acquireRequest).catch(() => null)
        if (kept?.status === 'acquired') {
          await this.rollBackStart(projectKey, input.operationId, kept.lease)
        }
        throw error
      }
      if (acquired.status !== 'acquired') {
        throw new Error(`scope_acquire_refused:${acquired.code}`)
      }
      snapshot = acquired.snapshot
      lease = acquired.lease
    }

    try {
      return await commitAppliedPipelineRun(
        { ...this.deps, nowMs: this.nowMs },
        projectKey,
        input,
        { stored: storedDef, pinned: storedDef.definition },
        snapshot,
        lease
      )
    } catch (error) {
      if (!input.preAcquired && !this.deps.runs.getAppliedRun(projectKey, input.operationId)) {
        await this.rollBackStart(projectKey, input.operationId, lease)
      }
      throw error
    }
  }

  /** Releases a start's lease without ever throwing, so the caller can rethrow the start's own error. */
  private async rollBackStart(
    projectKey: string,
    operationId: string,
    lease: ScopeLease
  ): Promise<void> {
    try {
      this.deps.runs.saveReceipt(
        projectKey,
        operationId,
        'engine.apply.rollback',
        'pending',
        { scopeId: lease.scopeId },
        lease,
        this.nowMs()
      )
    } catch {
      // the release below must still run, or the lease blocks every new press for its hour.
    }
    await releaseFailedPipelineStart(this.deps.scope, projectKey, operationId, lease).catch(
      () => undefined
    )
  }

  /** Switches an active scope to a new pipeline, invalidating prior in-flight checks (#1012). */
  async switchPipeline(
    projectKey: string,
    input: { scopeId: string; pipelineId: string; operationId: string; startStageId?: string }
  ): Promise<PipelineRunRecord> {
    // a repeated delivery must not stop the run the first one started.
    const prior = this.deps.runs.getAppliedRun(projectKey, input.operationId)
    if (prior) {
      return prior
    }
    const active = this.deps.runs.getActiveRunByScope(projectKey, input.scopeId)
    if (active) {
      await this.stopRun(projectKey, active.runId, 'switched')
    }
    const next = await this.apply(projectKey, {
      scopeId: input.scopeId,
      pipelineId: input.pipelineId,
      operationId: input.operationId,
      startStageId: input.startStageId
    })
    await reportRunMilestone(
      this.deps.scope,
      next,
      'pipeline-switched',
      `Switched to pipeline ${next.pipelineName}`
    )
    return next
  }

  /** Launches a stage worker with cast resolution, author tracking, and CAS binding. */
  async launchStageWorker(
    projectKey: string,
    input: {
      runId: string
      stageId: string
      memberKey: string
      role: StageSessionRole
      operationId: string
      enabledAgents: readonly EnabledAgentDescriptor[]
      skillAvailability?: SkillAvailabilityLookup | null
      promptOverride?: string
      relaunchOf?: string | null
      resources?: readonly SuppliedResource[]
      canKeepSession?: boolean
    }
  ): Promise<StageLaunchResult> {
    const run = this.requireRunning(projectKey, input.runId)
    const stage = this.stageDef(run, input.stageId)
    return launchStageWorkerForRun(
      {
        runs: this.deps.runs,
        library: this.deps.library,
        scope: this.deps.scope,
        gates: this.deps.gates,
        handoffs: this.deps.handoffs ?? {},
        nowIso: () => this.nowIso()
      },
      projectKey,
      run,
      stage,
      input
    )
  }

  hasUnresolvedLaunch(projectKey: string, runId: string, stageId: string): boolean {
    const run = this.deps.runs.getRun(projectKey, runId)
    return run !== null && unresolvedStageLaunch(this.deps.runs, run, stageId) !== null
  }

  /** Asks again for the current stage's start, when a stage with a handoff still waits on it. */
  async confirmReportedStart(projectKey: string, runId: string, stageId: string): Promise<void> {
    const run = this.deps.runs.getRun(projectKey, runId)
    if (run?.status === 'running' && run.currentStageId === stageId) {
      const { runs, scope, handoffs = {} } = this.deps
      const deps = { runs, scope, handoffs, nowIso: () => this.nowIso() }
      await confirmReportedStart(deps, run, this.stageDef(run, stageId))
    }
  }

  /** Records a reviewer verdict and enforces no-progress detection and round caps. */
  async recordVerdict(
    projectKey: string,
    input: {
      runId: string
      stageId: string
      memberKey: string
      bySessionId: string
      status: 'pass' | 'fail'
      reviewedHeadOid: string | null
      findingKeys?: readonly ReportedFinding[]
      summary?: string
      relayed?: boolean
      touchedFiles?: boolean
    }
  ): Promise<{ roundEnded: boolean; decisionId: string | null }> {
    const run = this.requireRunning(projectKey, input.runId)
    const stageState = run.stages[input.stageId]
    const binding = stageState?.sessions.find((s) => s.sessionId === input.bySessionId)
    if (binding && input.touchedFiles) {
      binding.taintedAsAuthor = true
      if (!run.authorSessionIds.includes(input.bySessionId)) {
        run.authorSessionIds.push(input.bySessionId)
      }
    }
    return commitStageVerdicts(this.verdictDeps(), run, {
      ...input,
      members: [{ memberKey: input.memberKey, reviewedHeadOid: input.reviewedHeadOid }],
      independenceUnchecked: false
    })
  }

  /**
   * Records a reviewer's verdict for every workspace of a review-gated stage (or the one named),
   * pinned to each Git workspace's current commit so a later change invalidates the pass.
   * A session known to be the author is refused. Any other caller only claims who it is, so the
   * verdict is marked as unchecked.
   */
  async recordReviewerVerdict(
    projectKey: string,
    input: {
      runId: string
      stageId: string
      bySessionId: string
      status: 'pass' | 'fail'
      summary: string
      findingKeys?: readonly ReportedFinding[]
      memberKey?: string
      /** The handoff the reporting session was started with. */
      handoffId?: string
      reviewedCommit?: string
    }
  ): Promise<{
    recordedFor: string[]
    roundEnded: boolean
    decisionId: string | null
    unpinned?: { memberKey: string; reason: 'dirty' | 'unreadable' }[]
  }> {
    const initial = this.requireRunning(projectKey, input.runId)
    if (initial.currentStageId !== input.stageId) {
      throw new Error('stage_not_current')
    }
    if (this.stageDef(initial, input.stageId).gate.kind !== 'reviewer') {
      throw new Error('stage_has_no_reviewer_gate')
    }
    if (isAuthorVerdict(initial.stages[input.stageId]!, initial.authorSessionIds, input)) {
      throw new Error(
        'reviewer_is_author: another agent reviews this work. Hand the stage over with stage_advance, and Pipelines asks for that review.'
      )
    }
    const fetched = await this.deps.scope.get(projectKey, initial.scopeId)
    if (!fetched.found || fetched.snapshot.lifecycleEpoch !== initial.scopeEpoch) {
      throw new Error('stale_scope_epoch')
    }
    const members = fetched.snapshot.members.filter(
      (member) => input.memberKey === undefined || member.memberKey === input.memberKey
    )
    if (input.memberKey !== undefined && members.length === 0) {
      throw new Error('member_not_in_scope')
    }
    if (input.reviewedCommit && members.length !== 1) {
      throw new Error('reviewed_commit_needs_member_key')
    }
    const ports = scopeGateExecution(initial, this.deps.gates)
    const pinned: ReviewedMember[] = []
    const reads = new Map<string, ExecutionSnapshotStateResult>()
    for (const member of members) {
      const state =
        member.kind === 'git'
          ? await ports.readWorkspaceState({
              projectKey: initial.projectKey,
              workspaceId: member.workspaceId,
              hostId: member.hostId
            })
          : null
      if (state) {
        reads.set(member.memberKey, state)
      }
      const current = reviewedMember(member.memberKey, state)
      // the gate compares it with HEAD, so a late pass for an older commit doesn't count.
      pinned.push(
        current.reviewedHeadOid && input.reviewedCommit
          ? { ...current, reviewedHeadOid: input.reviewedCommit }
          : current
      )
    }
    // a failed verdict can reach the round cap, whose card is bound to every workspace.
    const observed =
      input.status === 'fail' && this.stageDef(initial, input.stageId).rounds
        ? await observeMembers(initial, fetched.snapshot.members, this.deps.gates, reads).catch(
            (error: unknown) => {
              console.error(
                'Could not read every workspace for the review card',
                input.runId,
                error
              )
              return reads
            }
          )
        : reads
    const latest = this.requireRunning(projectKey, input.runId)
    if (wasReplaced(latest.stages[input.stageId], input.handoffId)) {
      throw new Error('session_replaced')
    }
    retireSeenApprovals(this.deps.runs, projectKey, input.runId, observed, this.nowIso())
    const run = this.requireRunning(projectKey, input.runId)
    const before = initial.stages[input.stageId]!
    const after = run.stages[input.stageId]!
    if (after.round !== before.round || after.attempts !== before.attempts) {
      throw new Error('review_round_changed: review the current work and record your verdict again')
    }
    const recorded = await commitStageVerdicts(this.verdictDeps(), run, {
      ...input,
      members: pinned,
      independenceUnchecked: true,
      observed: { members: fetched.snapshot.members, reads: observed }
    })
    const unpinned = pinned.flatMap((member) =>
      member.unpinnedReason ? [{ memberKey: member.memberKey, reason: member.unpinnedReason }] : []
    )
    return {
      recordedFor: pinned.map((member) => member.memberKey),
      ...recorded,
      ...(unpinned.length > 0 ? { unpinned } : {})
    }
  }

  /** Checks the current stage's gate and moves the run on when it passes. */
  async advanceStage(
    projectKey: string,
    input: StageAdvanceInput & { expectedRevision?: number }
  ): Promise<StageAdvanceResult> {
    const initial = this.requireRunning(projectKey, input.runId)
    if (input.expectedRevision !== undefined && input.expectedRevision !== initial.revision) {
      throw new Error('stale_run_revision')
    }
    if (initial.currentStageId !== input.stageId) {
      return { outcome: 'stale-discarded', run: initial }
    }
    if (wasReplaced(initial.stages[input.stageId], input.handoffId)) {
      return { outcome: 'stale-discarded', run: initial }
    }
    return advanceCurrentStage(
      {
        runs: this.deps.runs,
        scope: this.deps.scope,
        gates: this.deps.gates,
        testCommands: this.deps.library.testCommands,
        nowIso: () => this.nowIso(),
        refereeProvider: this.deps.refereeProvider
      },
      initial,
      this.stageDef(initial, input.stageId),
      input
    )
  }

  /** Consumes scope lifecycle and decision settlement events idempotently. */
  async handleScopeEvent(projectKey: string, event: ScopeEvent): Promise<boolean> {
    let run = this.deps.runs.getActiveRunByScope(projectKey, event.scopeId)
    if (!run || event.lifecycleEpoch < run.scopeEpoch) {
      return false
    }
    if (
      event.kind === 'scope.member.removed' &&
      event.membershipRevision <= run.membershipRevision
    ) {
      return false
    }
    if (event.kind === 'scope.closed' || event.kind === 'scope.member.removed') {
      const outcome =
        event.kind === 'scope.member.removed' && run.oneOff ? 'worktree-removed' : 'stopped'
      await this.stopRun(projectKey, run.runId, outcome)
      return true
    }
    if (event.kind === 'scope.worker.ended') {
      if (!endedStageSession(run, event)) {
        return false
      }
      // The revision stays, because raising it would discard a check that is running.
      this.deps.runs.commitRun(run, run.revision)
      return true
    }
    if (event.kind !== 'scope.decision.settled' || !run.currentStageId) {
      return false
    }
    const observed = await observeAnsweredInputs(this.deps, run, event)
    // the reads gave other callers time to move or stop the run.
    const latest = this.deps.runs.getActiveRunByScope(projectKey, event.scopeId)
    if (!latest?.currentStageId || latest.runId !== run.runId) {
      return false
    }
    run = latest
    const stage = this.stageDef(run, latest.currentStageId)
    const expectedRevision = run.revision
    const nowIso = this.nowIso()
    const applied = applySettledDecisionToRun(run, stage, event, nowIso, observed)
    if (applied === 'ignored') {
      noteDuplicateAnswer(this.deps.runs, run, event.decisionId)
      return false
    }
    run.revision += 1
    run.updatedAt = nowIso
    this.deps.runs.commitRun(run, expectedRevision)
    const replacement = run.stages[stage.id]!.filing
    if (applied === 'input-changed' && replacement) {
      // saved with the answer it replaces, so the tick sends it again if this doesn't.
      await sendStageFiling(this.deps.runs, this.deps.scope, run, stage, replacement, nowIso).catch(
        (error: unknown) => {
          console.error('Could not ask again after the workspace changed', run.runId, error)
        }
      )
    }
    if (run.status === 'completed' || run.status === 'stopped') {
      await finalizeTerminalRun(this.deps.scope, run, this.deps.runs)
    }
    return true
  }

  /** Stops an active run, persisting terminal history BEFORE releasing scope lease. */
  async stopRun(
    projectKey: string,
    runId: string,
    reason: 'stopped' | 'switched' | 'worktree-removed' = 'stopped',
    expectedRevision?: number
  ): Promise<PipelineRunRecord | null> {
    return stopPipelineRun(
      this.deps.runs,
      this.deps.scope,
      projectKey,
      runId,
      reason,
      this.nowIso(),
      expectedRevision
    )
  }

  private verdictDeps(): StageVerdictDeps {
    return { runs: this.deps.runs, scope: this.deps.scope, nowIso: () => this.nowIso() }
  }

  private requireRunning(projectKey: string, runId: string): PipelineRunRecord {
    const run = this.deps.runs.getRun(projectKey, runId)
    if (!run || run.status !== 'running') {
      throw new Error('pipeline_not_active')
    }
    return run
  }

  private stageDef(run: PipelineRunRecord, stageId: string): PipelineStage {
    const stage = run.definition.stages.find((s) => s.id === stageId)
    if (!stage) {
      throw new Error(`unknown_stage:${stageId}`)
    }
    return stage
  }
}
