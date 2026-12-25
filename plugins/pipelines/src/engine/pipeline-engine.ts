import type { ScopeEvent, ScopeLease, ScopeSnapshot } from '../contracts/workstreams-scope-v1'
import type { PipelineStage } from '../domain/pipeline-schema'
import { evaluateStageGate, type GateExecutionPorts } from '../gates/gate-evaluator'
import { usesMemberTestCommands } from '../gates/gate-member-results'
import { resolveMemberTestCommands } from '../gates/member-test-commands'
import { scopeGateExecution } from '../gates/scoped-gate-execution'
import type { DefinitionLibrary } from '../library/definition-library'
import { sha256Hex } from '../store/pipelines-db'
import type { EnabledAgentDescriptor, SkillAvailabilityLookup } from './cast-resolver'
import type { DeclaredTest, PipelineRunRecord, StageSessionRole } from './run-state'
import type { PipelineRunStore } from './run-store'
import { commitAppliedPipelineRun, type PipelineApplyInput } from './pipeline-apply-commit'
import { releaseFailedPipelineStart } from './pipeline-startup'
import { commitStageVerdicts, type StageVerdictDeps } from './stage-verdicts'
import { stopPipelineRun } from './pipeline-stop'
import type { WorkstreamsScopePort } from './scope-port'
import { launchStageWorkerForRun } from './stage-launch'
import {
  applySettledDecisionToRun,
  commitGateEvaluation,
  finalizeTerminalRun,
  lockTest,
  reportRunMilestone
} from './stage-transitions'

export type PipelineEngineDeps = {
  runs: PipelineRunStore
  library: DefinitionLibrary
  scope: WorkstreamsScopePort
  gates: GateExecutionPorts
  checkScopeProject?: (projectKey: string, snapshot: ScopeSnapshot) => Promise<void>
  nowMs?: () => number
}

// module-level because each command builds its own engine; a restart that ends a check empties it.
const runningGateChecks = new Set<string>()

function gateCheckKey(run: PipelineRunRecord): string {
  return `${run.runId}:${run.revision}`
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

    const storedDef = this.deps.library.get(projectKey, input.pipelineId)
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
    }
  ): Promise<
    { status: 'started'; sessionId: string } | { status: 'decision-filed'; decisionId: string }
  > {
    const run = this.requireRunning(projectKey, input.runId)
    const stage = this.stageDef(run, input.stageId)
    return launchStageWorkerForRun(
      {
        runs: this.deps.runs,
        library: this.deps.library,
        scope: this.deps.scope,
        nowIso: () => this.nowIso()
      },
      projectKey,
      run,
      stage,
      input
    )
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
      findingKeys?: string[]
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
   * The caller's identity can't be told apart from the author's, so the verdict is marked as such.
   */
  async recordReviewerVerdict(
    projectKey: string,
    input: {
      runId: string
      stageId: string
      bySessionId: string
      status: 'pass' | 'fail'
      summary: string
      findingKeys?: string[]
      memberKey?: string
    }
  ): Promise<{ recordedFor: string[]; roundEnded: boolean; decisionId: string | null }> {
    const initial = this.requireRunning(projectKey, input.runId)
    if (initial.currentStageId !== input.stageId) {
      throw new Error('stage_not_current')
    }
    if (this.stageDef(initial, input.stageId).gate.kind !== 'reviewer') {
      throw new Error('stage_has_no_reviewer_gate')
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
    const ports = scopeGateExecution(initial, this.deps.gates)
    const pinned: { memberKey: string; reviewedHeadOid: string | null }[] = []
    for (const member of members) {
      const state =
        member.kind === 'git'
          ? await ports.readWorkspaceState({
              projectKey: initial.projectKey,
              workspaceId: member.workspaceId,
              hostId: member.hostId
            })
          : null
      pinned.push({
        memberKey: member.memberKey,
        reviewedHeadOid: state?.state === 'git' ? state.headOid : null
      })
    }
    const run = this.requireRunning(projectKey, input.runId)
    const recorded = await commitStageVerdicts(this.verdictDeps(), run, {
      ...input,
      members: pinned,
      independenceUnchecked: true
    })
    return { recordedFor: pinned.map((member) => member.memberKey), ...recorded }
  }

  /**
   * Advances stage via isolated gate checks with strict #1012 originating identity validation
   * before and after async verification.
   */
  async advanceStage(
    projectKey: string,
    input: {
      runId: string
      stageId: string
      declaredTest?: DeclaredTest
      lockedTestContents?: string
      handoffNote?: string
    }
  ): Promise<{
    outcome: 'passed' | 'failed' | 'needs-approval' | 'check-error' | 'stale-discarded'
    run: PipelineRunRecord | null
  }> {
    const initial = this.requireRunning(projectKey, input.runId)
    if (initial.currentStageId !== input.stageId) {
      return { outcome: 'stale-discarded', run: initial }
    }
    const stage = this.stageDef(initial, input.stageId)
    const initialStage = initial.stages[input.stageId]!
    if (initialStage.decisions.some((decision) => decision.state === 'pending')) {
      return { outcome: 'needs-approval', run: initial }
    }
    if (initialStage.status === 'checking-gate' && runningGateChecks.has(gateCheckKey(initial))) {
      throw new Error('stage_gate_in_progress')
    }

    const fetched = await this.deps.scope.get(projectKey, initial.scopeId)
    if (
      !fetched.found ||
      !fetched.snapshot.active ||
      fetched.snapshot.lifecycleEpoch !== initial.scopeEpoch
    ) {
      return { outcome: 'stale-discarded', run: initial }
    }

    const preRevision = initial.revision
    if (usesMemberTestCommands(stage.gate)) {
      initialStage.testCommands = await resolveMemberTestCommands(
        {
          scope: this.deps.scope,
          overrides: this.deps.library.testCommands,
          readWorkspaceState: scopeGateExecution(initial, this.deps.gates).readWorkspaceState
        },
        projectKey,
        fetched.snapshot.members,
        (member) => ({ kind: 'member', scopeId: initial.scopeId, memberKey: member.memberKey })
      )
      const current = this.deps.runs.getRun(projectKey, initial.runId)
      if (current?.revision !== preRevision) {
        return { outcome: 'stale-discarded', run: current }
      }
    }
    initial.membershipRevision = fetched.snapshot.membershipRevision
    if (input.declaredTest) {
      initialStage.declaredTest = input.declaredTest
      if (
        stage.gate.kind === 'evidence' &&
        stage.gate.check === 'fails-at-base-passes-now' &&
        input.lockedTestContents !== undefined
      ) {
        initialStage.lockedTest = lockTest(
          input.declaredTest,
          input.lockedTestContents,
          fetched.snapshot.members[0]?.hostId ?? 'local',
          initialStage.startingCommitByMember
        )
      }
    }
    initialStage.handoffNote = input.handoffNote ?? null
    initialStage.status = 'checking-gate'
    initial.revision += 1
    initial.updatedAt = this.nowIso()
    this.deps.runs.commitRun(initial, preRevision)

    const origin = {
      runId: initial.runId,
      runRevision: initial.revision,
      scopeEpoch: initial.scopeEpoch,
      membershipRevision: initial.membershipRevision,
      stageId: stage.id,
      attempt: initialStage.attempts,
      round: initialStage.round
    }

    const checkKey = gateCheckKey(initial)
    runningGateChecks.add(checkKey)
    try {
      const evaluation = await evaluateStageGate(
        initial,
        stage,
        initialStage,
        fetched.snapshot.members,
        this.deps.gates
      )

      // #1012: Validate originating run, revision, epoch, membership, stage, attempt, and round.
      const latest = this.deps.runs.getRun(projectKey, origin.runId)
      const latestStage = latest?.stages[origin.stageId]
      if (
        !latest ||
        latest.status !== 'running' ||
        latest.revision !== origin.runRevision ||
        latest.scopeEpoch !== origin.scopeEpoch ||
        latest.membershipRevision !== origin.membershipRevision ||
        latest.currentStageId !== origin.stageId ||
        !latestStage ||
        latestStage.status !== 'checking-gate' ||
        latestStage.attempts !== origin.attempt ||
        latestStage.round !== origin.round
      ) {
        return { outcome: 'stale-discarded', run: latest }
      }
      const postScope = await this.deps.scope.get(projectKey, latest.scopeId)
      if (
        !postScope.found ||
        !postScope.snapshot.active ||
        postScope.snapshot.lifecycleEpoch !== origin.scopeEpoch ||
        postScope.snapshot.membershipRevision !== origin.membershipRevision
      ) {
        return { outcome: 'stale-discarded', run: this.reopenStage(initial, stage) }
      }

      return await commitGateEvaluation({
        runs: this.deps.runs,
        scope: this.deps.scope,
        run: latest,
        stage,
        evaluation,
        expectedRevision: origin.runRevision,
        defaultHostId: fetched.snapshot.members[0]?.hostId ?? 'local',
        lockedTestContents: input.lockedTestContents,
        nowIso: this.nowIso()
      })
    } catch (error) {
      try {
        this.reopenStage(initial, stage)
      } catch {
        // the caller needs the original error; the next advance checks the stage again.
      }
      throw error
    } finally {
      runningGateChecks.delete(checkKey)
    }
  }

  /** Reopens a stage whose check ended without a result, unless the run has moved since it began. */
  private reopenStage(checked: PipelineRunRecord, stage: PipelineStage): PipelineRunRecord | null {
    const latest = this.deps.runs.getRun(checked.projectKey, checked.runId)
    const state = latest?.stages[stage.id]
    if (latest?.revision === checked.revision && state?.status === 'checking-gate') {
      state.status = stage.rounds ? 'in-round' : 'open'
      latest.revision += 1
      latest.updatedAt = this.nowIso()
      this.deps.runs.commitRun(latest, checked.revision)
    }
    return latest
  }

  /** Consumes scope lifecycle and decision settlement events idempotently. */
  async handleScopeEvent(projectKey: string, event: ScopeEvent): Promise<boolean> {
    const run = this.deps.runs.getActiveRunByScope(projectKey, event.scopeId)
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
    if (event.kind !== 'scope.decision.settled' || !run.currentStageId) {
      return false
    }
    const stage = this.stageDef(run, run.currentStageId)
    const expectedRevision = run.revision
    const nowIso = this.nowIso()
    if (applySettledDecisionToRun(run, stage, event, nowIso) === 'ignored') {
      return false
    }
    run.revision += 1
    run.updatedAt = nowIso
    this.deps.runs.commitRun(run, expectedRevision)
    if (run.status === 'completed' || run.status === 'stopped') {
      await finalizeTerminalRun(this.deps.scope, run, this.deps.runs)
    }
    return true
  }

  /** Stops an active run, persisting terminal history BEFORE releasing scope lease. */
  async stopRun(
    projectKey: string,
    runId: string,
    reason: 'stopped' | 'switched' | 'worktree-removed' = 'stopped'
  ): Promise<PipelineRunRecord | null> {
    return stopPipelineRun(
      this.deps.runs,
      this.deps.scope,
      projectKey,
      runId,
      reason,
      this.nowIso()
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
