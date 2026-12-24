import type { ScopeEvent, ScopeLease, ScopeSnapshot } from '../contracts/workstreams-scope-v1'
import type { PipelineDefinition, PipelineStage } from '../domain/pipeline-schema'
import { evaluateStageGate, type GateExecutionPorts } from '../gates/gate-evaluator'
import type { DefinitionLibrary } from '../library/definition-library'
import { sha256Hex } from '../store/pipelines-db'
import type { EnabledAgentDescriptor, SkillAvailabilityLookup } from './cast-resolver'
import {
  createInitialStagesMap,
  type OneOffMetadata,
  type PipelineRunRecord,
  type StageSessionRole
} from './run-state'
import { pipelineRunId, type PipelineRunStore } from './run-store'
import { readPipelineStartingCommits, releaseFailedPipelineStart } from './pipeline-startup'
import { stopPipelineRun } from './pipeline-stop'
import type { WorkstreamsScopePort } from './scope-port'
import { findingsSignature, type SkipFacts } from './skip-evaluator'
import { launchStageWorkerForRun } from './stage-launch'
import {
  applySettledDecisionToRun,
  commitGateEvaluation,
  fileStageDecision,
  finalizeTerminalRun,
  openNextEligibleStage,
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

export class PipelineEngine {
  private readonly nowMs: () => number

  constructor(private readonly deps: PipelineEngineDeps) {
    this.nowMs = deps.nowMs ?? Date.now
  }

  private nowIso(): string {
    return new Date(this.nowMs()).toISOString()
  }

  /** Applies a pinned pipeline definition to an active Workstream scope. */
  async apply(
    projectKey: string,
    input: {
      scopeId: string
      pipelineId: string
      operationId: string
      startStageId?: string
      goal?: string
      skipFacts?: SkipFacts
      oneOff?: OneOffMetadata | null
      preAcquired?: { snapshot: ScopeSnapshot; lease: NonNullable<PipelineRunRecord['lease']> }
    }
  ): Promise<PipelineRunRecord> {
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
      return await this.commitAppliedRun(
        projectKey,
        input,
        storedDef,
        storedDef.definition,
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

  private async rollBackStart(
    projectKey: string,
    operationId: string,
    lease: ScopeLease
  ): Promise<void> {
    this.deps.runs.saveReceipt(
      projectKey,
      operationId,
      'engine.apply.rollback',
      'pending',
      { scopeId: lease.scopeId },
      lease,
      this.nowMs()
    )
    await releaseFailedPipelineStart(this.deps.scope, projectKey, operationId, lease)
  }

  private async commitAppliedRun(
    projectKey: string,
    input: Parameters<PipelineEngine['apply']>[1],
    storedDef: NonNullable<ReturnType<DefinitionLibrary['get']>>,
    pinned: PipelineDefinition,
    snapshot: ScopeSnapshot,
    lease: NonNullable<PipelineRunRecord['lease']>
  ): Promise<PipelineRunRecord> {
    const definition = structuredClone(pinned)
    const nowIso = this.nowIso()
    const runId = pipelineRunId(projectKey, snapshot.scopeId, input.operationId)
    const stages = createInitialStagesMap(definition)

    const startingCommitByMember = await readPipelineStartingCommits(this.deps, projectKey, {
      runId,
      snapshot,
      lease
    })

    const run: PipelineRunRecord = {
      projectKey,
      runId,
      scopeId: snapshot.scopeId,
      pipelineId: storedDef.id,
      pipelineName: definition.name,
      definitionRevision: storedDef.revision,
      definitionDigest: storedDef.digest,
      definition,
      oneOff: input.oneOff ?? null,
      status: 'running',
      currentStageId: null,
      revision: 1,
      scopeEpoch: snapshot.lifecycleEpoch,
      membershipRevision: snapshot.membershipRevision,
      lease,
      stages,
      authorSessionIds: [],
      authorFamiliesByMember: {},
      orchestratorUnresponsiveSince: null,
      rewakeSentAt: null,
      startedAt: nowIso,
      updatedAt: nowIso,
      finishedAt: null,
      archivedAt: null
    }

    const startIndex = input.startStageId
      ? Math.max(
          0,
          definition.stages.findIndex((s) => s.id === input.startStageId)
        )
      : 0

    for (let i = 0; i < startIndex; i++) {
      const s = run.stages[definition.stages[i]!.id]!
      s.status = 'skipped'
      s.skippedBy = 'user'
      s.skipReason = 'Started at later stage'
      s.finishedAt = nowIso
    }

    const nextStatus = openNextEligibleStage(
      run,
      startIndex,
      startingCommitByMember,
      input.skipFacts,
      nowIso
    )
    const committed = this.deps.runs.commitRun(run)
    this.deps.runs.saveReceipt(
      projectKey,
      input.operationId,
      'engine.apply',
      'committed',
      { scopeId: snapshot.scopeId, pipelineId: input.pipelineId },
      { runId: committed.runId },
      this.nowMs()
    )

    // Persist final record BEFORE releasing scope when all stages skipped (no orchestrator launch).
    if (nextStatus === 'completed' && committed.lease) {
      await this.deps.scope.release(projectKey, {
        operationId: `rel_${committed.runId}_all_skipped`,
        leaseId: committed.lease.leaseId,
        token: committed.lease.token,
        scopeId: committed.scopeId,
        outcome: 'finished',
        prUrl: null
      })
      return committed
    }

    await reportRunMilestone(
      this.deps.scope,
      committed,
      'pipeline-applied',
      input.goal
        ? `Applied pipeline ${definition.name}. The owner wants: ${input.goal}`
        : `Applied pipeline ${definition.name}`
    )
    return committed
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
    if (run.currentStageId !== input.stageId) {
      throw new Error('stage_not_current')
    }
    const stage = this.stageDef(run, input.stageId)
    const stageState = run.stages[input.stageId]!
    const expectedRevision = run.revision
    const binding = stageState.sessions.find((s) => s.sessionId === input.bySessionId)
    if (binding && input.touchedFiles) {
      binding.taintedAsAuthor = true
      if (!run.authorSessionIds.includes(input.bySessionId)) {
        run.authorSessionIds.push(input.bySessionId)
      }
    }
    const keys = input.findingKeys ?? []
    stageState.verdicts.push({
      round: stageState.round,
      memberKey: input.memberKey,
      status: input.status,
      bySessionId: input.bySessionId,
      relayed: input.relayed ?? false,
      reviewedHeadOid: input.reviewedHeadOid,
      findingKeys: keys,
      summary: input.summary ?? '',
      at: this.nowIso()
    })

    let capReason: string | null = null
    if (input.status === 'fail' && stage.rounds) {
      const sig = findingsSignature(keys)
      if (
        stage.rounds.stopOnNoProgress &&
        keys.length > 0 &&
        stageState.lastFailFindingsSignature === sig
      ) {
        capReason = 'no-progress'
      }
      stageState.lastFailFindingsSignature = sig
      if (stageState.round + 1 >= stage.rounds.max + stageState.extraRounds) {
        capReason = capReason ?? 'round-cap'
      }
    }

    run.revision += 1
    run.updatedAt = this.nowIso()
    this.deps.runs.commitRun(run, expectedRevision)

    if (capReason) {
      const decisionId = await fileStageDecision(
        this.deps.runs,
        this.deps.scope,
        run,
        stage,
        'round-cap',
        capReason === 'no-progress'
          ? 'Review findings repeated without progress.'
          : 'Maximum review rounds reached.',
        [],
        this.nowIso()
      )
      return { roundEnded: true, decisionId }
    }
    return { roundEnded: false, decisionId: null }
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
      declaredTest?: { memberKey: string; command: string; testFilePath: string }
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
    if (initialStage.status === 'checking-gate') {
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
    initial.membershipRevision = fetched.snapshot.membershipRevision
    if (input.declaredTest) {
      initialStage.declaredTest = input.declaredTest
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
      latestStage.status = 'open'
      latest.revision += 1
      latest.updatedAt = this.nowIso()
      this.deps.runs.commitRun(latest, origin.runRevision)
      return { outcome: 'stale-discarded', run: latest }
    }

    return commitGateEvaluation({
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
      await finalizeTerminalRun(
        this.deps.scope,
        run,
        run.status === 'completed' ? 'finished' : 'stopped',
        this.deps.runs
      )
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
