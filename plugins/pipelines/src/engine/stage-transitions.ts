import { randomUUID } from 'node:crypto'
import type { RefereeProvider } from '@quirky/plugin-sdk/referee'
import type { ScopeEvent } from '../contracts/workstreams-scope-v1'
import type { PipelineStage } from '../domain/pipeline-schema'
import { stageUsesHandoffs } from '../domain/stage-sides'
import type { GateEvaluationSummary } from '../gates/gate-evaluator'
import { sha256Hex } from '../store/pipelines-db'
import type { PipelineRunRecord, StageDecisionKind, StageOutputSnapshot } from './run-state'
import type { PipelineRunStore } from './run-store'
import type { WorkstreamsScopePort } from './scope-port'
import { decisionOptionsFor, evaluateSkipCondition, type SkipFacts } from './skip-evaluator'
import { stageAttemptCap } from './stage-attempt-cap'
import { stageApprovalBody, stageDecisionTitle } from './stage-approval-text'
import { consultStageReferee, stalledStageBody, withdrawEscalation } from './stage-referee'

const LIAISON_MIRRORED_KINDS: Record<string, true> = {
  'pipeline-applied': true,
  'pipeline-switched': true,
  'pipeline-complete': true,
  'pipeline-stopped': true,
  'stage-passed': true,
  'stage-skipped': true,
  'stage-orchestrator-unresponsive': true
}

export function openNextEligibleStage(
  run: PipelineRunRecord,
  fromIndex: number,
  startingCommitByMember: Record<string, string>,
  skipFacts: SkipFacts | undefined,
  nowIso: string
): 'running' | 'completed' {
  for (let i = fromIndex; i < run.definition.stages.length; i++) {
    const stage = run.definition.stages[i]!
    const st = run.stages[stage.id]!
    st.startingCommitByMember = { ...startingCommitByMember }
    if (skipFacts && stage.skipConditions.length > 0 && !stage.required) {
      const matched = stage.skipConditions
        .map((c) => evaluateSkipCondition(c, skipFacts))
        .find((r) => r.met)
      if (matched) {
        st.status = 'skipped'
        st.skippedBy = 'condition'
        st.skipReason = matched.reason
        st.finishedAt = nowIso
        continue
      }
    }
    st.status = stage.rounds ? 'in-round' : 'open'
    st.openedAt = nowIso
    run.currentStageId = stage.id
    return 'running'
  }
  run.currentStageId = null
  run.status = 'completed'
  run.finishedAt = nowIso
  if (run.oneOff) {
    run.oneOff.outcome = 'finished'
    run.archivedAt = nowIso
  }
  return 'completed'
}

export async function reportRunMilestone(
  scope: WorkstreamsScopePort,
  run: PipelineRunRecord,
  kind: string,
  summary: string,
  payload?: Record<string, string>
): Promise<void> {
  if (!run.lease) {
    return
  }
  await scope.report(run.projectKey, {
    ...(payload ? { payload } : {}),
    operationId: `rep_${run.runId}_${run.revision}_${kind}`,
    leaseId: run.lease.leaseId,
    token: run.lease.token,
    scopeId: run.scopeId,
    expectedEpoch: run.scopeEpoch,
    kind,
    summary,
    subject: run.currentStageId,
    mirrorToLiaison: Object.hasOwn(LIAISON_MIRRORED_KINDS, kind)
  })
}

export async function finalizeTerminalRun(
  scope: WorkstreamsScopePort,
  run: PipelineRunRecord,
  outcome: 'finished' | 'stopped' | 'worktree-removed',
  runs: PipelineRunStore
): Promise<void> {
  if (!run.lease) {
    return
  }
  await reportRunMilestone(
    scope,
    run,
    outcome === 'finished' ? 'pipeline-complete' : 'pipeline-stopped',
    outcome === 'finished' ? `Completed ${run.pipelineName}` : `Stopped ${run.pipelineName}`
  ).catch(() => {})
  const released = await scope
    .release(run.projectKey, {
      operationId: `rel_${run.runId}_${outcome}`,
      leaseId: run.lease.leaseId,
      token: run.lease.token,
      scopeId: run.scopeId,
      outcome,
      prUrl: run.oneOff?.prUrl ?? null
    })
    .catch(() => null)
  if (released && released.status !== 'refused') {
    runs.saveReceipt(
      run.projectKey,
      run.runId,
      'engine.finalize',
      'completed',
      {},
      null,
      Date.now()
    )
  }
}

export async function fileStageDecision(
  runs: PipelineRunStore,
  scope: WorkstreamsScopePort,
  run: PipelineRunRecord,
  stage: PipelineStage,
  kind: StageDecisionKind,
  body: string,
  degradedReasons: string[],
  nowIso: string
): Promise<string> {
  const pending = runs
    .getRun(run.projectKey, run.runId)
    ?.stages[stage.id]?.decisions.find((decision) => decision.state === 'pending')
  if (pending) {
    return pending.decisionId
  }
  if (!run.lease) {
    throw new Error('missing_scope_lease')
  }
  const correlationId = `corr_${randomUUID().replace(/-/g, '').slice(0, 16)}`
  const filed = await scope.requestDecision(run.projectKey, {
    operationId: `dec_${run.runId}_${stage.id}_${run.revision}_${kind}`,
    leaseId: run.lease.leaseId,
    token: run.lease.token,
    scopeId: run.scopeId,
    expectedEpoch: run.scopeEpoch,
    correlationId,
    kind,
    floor: stage.required ? 'required-stage' : 'advisory',
    title: stageDecisionTitle(stage, kind),
    body,
    options: decisionOptionsFor(kind)
  })
  if (filed.status !== 'filed') {
    throw new Error(`decision_refused:${filed.code}`)
  }
  const fresh = runs.getRun(run.projectKey, run.runId)
  if (fresh && fresh.status === 'running') {
    const expected = fresh.revision
    const st = fresh.stages[stage.id]!
    st.status = 'waiting-on-you'
    st.decisions.push({
      decisionId: filed.decisionId,
      correlationId,
      kind,
      state: 'pending',
      by: null,
      at: nowIso,
      round: stage.rounds ? st.round : null,
      optionId: null,
      degradedReasons
    })
    fresh.revision += 1
    fresh.updatedAt = nowIso
    runs.commitRun(fresh, expected)
  }
  return filed.decisionId
}

export function applySettledDecisionToRun(
  run: PipelineRunRecord,
  stage: PipelineStage,
  event: Extract<ScopeEvent, { kind: 'scope.decision.settled' }>,
  nowIso: string
): 'applied' | 'ignored' {
  if (event.lifecycleEpoch !== run.scopeEpoch) {
    return 'ignored'
  }
  const stageState = run.stages[stage.id]!
  const dec = stageState.decisions.find(
    (d) => d.decisionId === event.decisionId && d.state === 'pending'
  )
  if (!dec || (stage.required && event.settledBy === 'liaison')) {
    return 'ignored'
  }
  dec.state = 'settled'
  dec.by = event.actor ?? event.settledBy
  dec.optionId = event.optionId
  dec.settledAt = nowIso
  const byOwner = event.settledBy === 'owner' || event.settledBy === 'paired-device'
  if (byOwner && event.text?.trim() && stageUsesHandoffs(stage)) {
    dec.note = event.text.trim()
  }

  for (const other of stageState.decisions) {
    if (other.state === 'pending') {
      other.state = 'withdrawn'
    }
  }

  const opt = event.optionId
  if (opt === 'approve' || opt === 'accept') {
    stageState.status = 'passed'
    stageState.passedBy = opt === 'approve' ? 'approved' : 'accepted'
    stageState.finishedAt = nowIso
    const idx = run.definition.stages.findIndex((s) => s.id === stage.id)
    openNextEligibleStage(run, idx + 1, stageState.startingCommitByMember, undefined, nowIso)
  } else if (opt === 'skip') {
    stageState.status = 'skipped'
    stageState.skippedBy = event.settledBy === 'liaison' ? 'liaison' : 'user'
    stageState.skipReason = event.text ?? 'Skipped by decision'
    stageState.finishedAt = nowIso
    const idx = run.definition.stages.findIndex((s) => s.id === stage.id)
    openNextEligibleStage(run, idx + 1, stageState.startingCommitByMember, undefined, nowIso)
  } else if (opt === 'stop') {
    run.status = 'stopped'
    run.finishedAt = nowIso
    if (run.oneOff) {
      run.oneOff.outcome = 'stopped'
      run.archivedAt = nowIso
    }
  } else if (opt === 'more-rounds') {
    stageState.extraRounds += 1
    stageState.round += 1
    stageState.status = 'in-round'
  } else if (opt === 'keep-trying' || opt === 'retry') {
    stageState.extraAttempts += 1
    stageState.consecutiveCheckErrors = 0
    stageState.status = stage.rounds ? 'in-round' : 'open'
  } else if (opt === 'allow-more') {
    stageState.extraRelaunches += 1
    stageState.status = stage.rounds ? 'in-round' : 'open'
  } else if (opt === 'relax') {
    stageState.castOverrides.push({ selector: { kind: 'relax' }, decisionId: dec.decisionId })
    stageState.status = stage.rounds ? 'in-round' : 'open'
  } else if (opt === 'prompt-only') {
    stageState.allowPromptOnly = true
    stageState.status = stage.rounds ? 'in-round' : 'open'
  } else {
    stageState.status = stage.rounds ? 'in-round' : 'open'
  }
  return 'applied'
}

export async function commitGateEvaluation(deps: {
  runs: PipelineRunStore
  scope: WorkstreamsScopePort
  run: PipelineRunRecord
  stage: PipelineStage
  evaluation: GateEvaluationSummary
  outputs: StageOutputSnapshot[]
  expectedRevision: number
  defaultHostId: string
  lockedTestContents?: string
  nowIso: string
  refereeProvider?: RefereeProvider
}): Promise<{
  outcome: 'passed' | 'failed' | 'needs-approval' | 'check-error'
  run: PipelineRunRecord | null
}> {
  const { runs, scope, run, stage, evaluation, expectedRevision, nowIso } = deps
  const st = run.stages[stage.id]!
  st.gateResults.push(...evaluation.results)
  st.outputSnapshots = [...(st.outputSnapshots ?? []), ...deps.outputs]

  if (evaluation.outcome === 'passed') {
    if (
      stage.gate.kind === 'evidence' &&
      stage.gate.check === 'test-fails-now' &&
      st.declaredTest &&
      deps.lockedTestContents !== undefined
    ) {
      const nextStage =
        run.definition.stages[run.definition.stages.findIndex((s) => s.id === stage.id) + 1]
      if (nextStage) {
        run.stages[nextStage.id]!.lockedTest = {
          memberKey: st.declaredTest.memberKey,
          hostId: deps.defaultHostId,
          command: st.declaredTest.command,
          testFilePath: st.declaredTest.testFilePath,
          commitOid: st.startingCommitByMember[st.declaredTest.memberKey] ?? '',
          contentsSha256: sha256Hex(deps.lockedTestContents),
          contents: deps.lockedTestContents
        }
      }
    }
    if (evaluation.prUrl && run.oneOff) {
      run.oneOff.prUrl = evaluation.prUrl
    }
    if (stage.handoffApproval) {
      st.status = 'waiting-on-you'
      run.revision += 1
      run.updatedAt = nowIso
      runs.commitRun(run, expectedRevision)
      await fileStageDecision(
        runs,
        scope,
        run,
        stage,
        'handoff-approval',
        stageApprovalBody(run, stage, null),
        [],
        nowIso
      )
      return { outcome: 'needs-approval', run: runs.getRun(run.projectKey, run.runId) }
    }
    st.status = 'passed'
    st.passedBy = 'gate'
    st.finishedAt = nowIso
    st.consecutiveCheckErrors = 0
    const idx = run.definition.stages.findIndex((s) => s.id === stage.id)
    const nextStatus = openNextEligibleStage(
      run,
      idx + 1,
      st.startingCommitByMember,
      undefined,
      nowIso
    )
    run.revision += 1
    run.updatedAt = nowIso
    runs.commitRun(run, expectedRevision)
    await reportRunMilestone(scope, run, 'stage-passed', `Stage ${stage.name} passed`)
    if (nextStatus === 'completed') {
      await finalizeTerminalRun(scope, run, 'finished', runs)
    }
    return { outcome: 'passed', run }
  }

  if (evaluation.outcome === 'needs-approval') {
    st.status = stage.rounds ? 'in-round' : 'open'
    run.revision += 1
    run.updatedAt = nowIso
    runs.commitRun(run, expectedRevision)
    try {
      await fileStageDecision(
        runs,
        scope,
        run,
        stage,
        'stage-approval',
        stageApprovalBody(run, stage, stage.gate.kind === 'approval' ? null : evaluation.reason),
        evaluation.degradedReasons,
        nowIso
      )
    } catch (error) {
      if (!evaluation.results.some((result) => result.outcome === 'unavailable')) {
        throw error
      }
      return { outcome: 'check-error', run: runs.getRun(run.projectKey, run.runId) }
    }
    return { outcome: 'needs-approval', run: runs.getRun(run.projectKey, run.runId) }
  }

  if (evaluation.outcome === 'check-error') {
    st.consecutiveCheckErrors += 1
    st.status = stage.rounds ? 'in-round' : 'open'
    run.revision += 1
    run.updatedAt = nowIso
    runs.commitRun(run, expectedRevision)
    if (st.consecutiveCheckErrors >= 3) {
      await fileStageDecision(
        runs,
        scope,
        run,
        stage,
        'check-errors',
        'Gate check errored 3 consecutive times.',
        [],
        nowIso
      )
    }
    return { outcome: 'check-error', run }
  }

  st.attempts += 1
  st.consecutiveCheckErrors = 0
  st.status = stage.rounds ? 'in-round' : 'open'
  const cap = stageAttemptCap(stage, st)
  run.revision += 1
  run.updatedAt = nowIso
  runs.commitRun(run, expectedRevision)
  const advice = await consultStageReferee(
    { runs, provider: deps.refereeProvider, nowMs: Date.parse(nowIso) },
    run,
    stage
  )
  if (advice?.effective?.action === 'escalate') {
    try {
      await fileStageDecision(
        runs,
        scope,
        run,
        stage,
        'progress-stalled',
        stalledStageBody(stage, advice),
        [],
        nowIso
      )
    } catch (error) {
      console.error('Could not ask about a stalled stage', run.runId, stage.id, error)
      withdrawEscalation(runs, run, stage)
    }
  }
  if (st.attempts >= cap) {
    await fileStageDecision(
      runs,
      scope,
      run,
      stage,
      'attempts-exhausted',
      `Stage failed verification after ${st.attempts} attempt(s).`,
      [],
      nowIso
    )
  }
  return { outcome: 'failed', run: advice ? runs.getRun(run.projectKey, run.runId) : run }
}
