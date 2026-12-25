import type { RefereeProvider } from '@quirky/plugin-sdk/referee'
import type { ScopeEvent } from '../contracts/workstreams-scope-v1'
import type { PipelineStage } from '../domain/pipeline-schema'
import { stageUsesHandoffs } from '../domain/stage-sides'
import { isUnconfirmedHeadMismatch } from '../gates/draft-pr-member-result'
import type { GateEvaluationSummary } from '../gates/gate-evaluator'
import { lockDeclaredTest } from '../gates/locked-test'
import type { PipelineRunRecord, StageDecisionKind, StageOutputSnapshot } from './run-state'
import type { PipelineRunStore } from './run-store'
import type { WorkstreamsScopePort } from './scope-port'
import { evaluateSkipCondition, type SkipFacts } from './skip-evaluator'
import { stageAttemptCap } from './stage-attempt-cap'
import { stageApprovalBody } from './stage-approval-text'
import { fileStageDecision, recordFiledDecision } from './stage-decision-filing'
import { brokenProofText, currentBrokenProof } from './broken-proof'
import { applyAnsweredProof, type AnsweredInputs } from './stage-answer-proof'
import type { StageProofBinding } from './stage-proof'
import { consultStageReferee, stalledStageBody } from './stage-referee'
import { abandonUnconfirmedStart } from './unconfirmed-start'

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
  runs: PipelineRunStore
): Promise<void> {
  if (!run.lease) {
    return
  }
  const outcome = run.oneOff?.outcome ?? (run.status === 'completed' ? 'finished' : 'stopped')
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
  // left pending, it is retried behind the runs that haven't been tried since.
  const status = released && released.status !== 'refused' ? 'completed' : 'pending'
  runs.saveReceipt(run.projectKey, run.runId, 'engine.finalize', status, {}, null, Date.now())
}

/** On a stage with a handoff, a written answer to a limit allows one more, or no agent could act on it. */
const WRITTEN_ANSWER_ALLOWS: Partial<Record<StageDecisionKind, string>> = {
  'attempts-exhausted': 'keep-trying',
  'rechecks-exhausted': 'retry',
  'relaunches-exhausted': 'allow-more'
}

export function applySettledDecisionToRun(
  run: PipelineRunRecord,
  stage: PipelineStage,
  event: Extract<ScopeEvent, { kind: 'scope.decision.settled' }>,
  nowIso: string,
  answered: AnsweredInputs = { members: [], reads: new Map() }
): 'applied' | 'ignored' | 'input-changed' {
  if (event.lifecycleEpoch !== run.scopeEpoch) {
    return 'ignored'
  }
  const stageState = run.stages[stage.id]!
  // the answer can arrive before the filing reply, or instead of a lost one.
  const filed = stageState.filing?.decision.correlationId === event.correlationId
  if (filed) {
    recordFiledDecision(run, stageState, event.decisionId)
  }
  const dec = stageState.decisions.find(
    (d) => d.decisionId === event.decisionId && d.state === 'pending'
  )
  if (!dec || ((stage.required || dec.covers?.length) && event.settledBy === 'liaison')) {
    return filed ? 'applied' : 'ignored'
  }
  dec.state = 'settled'
  dec.by = event.actor ?? event.settledBy
  dec.optionId = event.optionId
  dec.settledAt = nowIso
  dec.settledBy = event.settledBy
  dec.sessionsWhenSettled = stageState.sessions.length
  if (stageState.startingHandoff?.unanswered) {
    dec.startWhenSettled = stageState.startingHandoff.id
  }
  if (dec.kind === 'handoff-paused') {
    abandonUnconfirmedStart(stageState, 'owner-told')
  }
  const reply = event.text?.trim()
  if (reply) {
    dec.reply = reply
  }

  for (const other of stageState.decisions) {
    if (other.state === 'pending') {
      other.state = 'withdrawn'
    }
  }

  const opt =
    event.optionId ?? (stageUsesHandoffs(stage) ? WRITTEN_ANSWER_ALLOWS[dec.kind] : undefined)
  if (
    (opt === 'approve' || opt === 'accept' || opt === 'skip') &&
    applyAnsweredProof(run, stage, dec, answered, nowIso) === 'input-changed'
  ) {
    return 'input-changed'
  }
  if (opt === 'approve' || opt === 'accept') {
    // an owner can pass a reproduction whose check was unavailable; the fix still needs its test.
    if (opt === 'approve') {
      lockDeclaredTest(run, stage)
    }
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
    for (const { id, recheck } of run.definition.stages) {
      if (recheck && dec.kind === 'rechecks-exhausted' && dec.covers?.includes(id)) {
        const checked = run.stages[id]!
        checked.extraRechecks = (checked.extraRechecks ?? 0) + 1
      }
    }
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
    const next = run.definition.stages[run.definition.stages.indexOf(stage) + 1]
    if (run.oneOff && next) {
      // locked when this stage's check passed, before the owner sent it back.
      run.stages[next.id]!.lockedTest = null
    }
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
  nowIso: string
  proof?: StageProofBinding
  refereeProvider?: RefereeProvider
}): Promise<{
  outcome: 'passed' | 'failed' | 'needs-approval' | 'check-error'
  run: PipelineRunRecord | null
}> {
  const { runs, scope, run, stage, evaluation, expectedRevision, nowIso } = deps
  const { changes = [], ...binding } = deps.proof ?? {}
  const changed = changes.join(' ')
  const st = run.stages[stage.id]!
  st.gateResults.push(...evaluation.results)
  st.outputSnapshots = [...(st.outputSnapshots ?? []), ...deps.outputs]
  if (evaluation.outcome === 'passed' || evaluation.outcome === 'needs-approval') {
    delete st.unreportedCheck
  }

  if (evaluation.outcome === 'passed') {
    lockDeclaredTest(run, stage)
    if (evaluation.prUrl && run.oneOff) {
      run.oneOff.prUrl = evaluation.prUrl
    }
    if (changed || (stage.handoffApproval && !evaluation.skipReason)) {
      st.status = 'waiting-on-you'
      run.revision += 1
      run.updatedAt = nowIso
      runs.commitRun(run, expectedRevision)
      await fileStageDecision(
        runs,
        scope,
        run,
        stage,
        evaluation.askAs ?? 'handoff-approval',
        stageApprovalBody(run, stage, changed || null),
        [],
        nowIso,
        binding
      )
      return { outcome: 'needs-approval', run: runs.getRun(run.projectKey, run.runId) }
    }
    if (evaluation.skipReason) {
      st.status = 'skipped'
      st.skippedBy = 'condition'
      st.skipReason = evaluation.skipReason
    } else {
      st.status = 'passed'
      st.passedBy = 'gate'
    }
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
    const moved = evaluation.skipReason ? 'skipped' : 'passed'
    await reportRunMilestone(scope, run, `stage-${moved}`, `Stage ${stage.name} ${moved}`)
    if (nextStatus === 'completed') {
      await finalizeTerminalRun(scope, run, runs)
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
        evaluation.askAs ?? 'stage-approval',
        stageApprovalBody(
          run,
          stage,
          [stage.gate.kind === 'approval' ? '' : evaluation.reason, changed]
            .filter(Boolean)
            .join(' ') || null
        ),
        evaluation.degradedReasons,
        nowIso,
        binding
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
    // a pull request head the host may still be caching doesn't count towards asking the owner.
    const counts = !evaluation.results
      .filter((result) => result.outcome === 'check-error')
      .every((result) => isUnconfirmedHeadMismatch(st.gateResults, result))
    st.consecutiveCheckErrors += counts || evaluation.results.length === 0 ? 1 : 0
    st.status = stage.rounds ? 'in-round' : 'open'
    run.revision += 1
    run.updatedAt = nowIso
    runs.commitRun(run, expectedRevision)
    if (counts && st.consecutiveCheckErrors >= 3) {
      await fileStageDecision(
        runs,
        scope,
        run,
        stage,
        'check-errors',
        ['Gate check errored 3 consecutive times.', changed].filter(Boolean).join(' '),
        [],
        nowIso,
        binding
      )
    }
    return { outcome: 'check-error', run }
  }

  // a one-off's reviewer starts only after this hand-over, so asking for one is no failed attempt.
  const atWork = st.sessions.at(-1)
  const asksForReviewer =
    run.oneOff !== null &&
    atWork?.role !== 'check' &&
    evaluation.results.length > 0 &&
    evaluation.results.every((result) => result.reason === 'missing_verdict')
  if (asksForReviewer) {
    if (atWork) {
      atWork.awaitsReview = true
    }
  } else {
    st.attempts += 1
  }
  st.consecutiveCheckErrors = 0
  st.status = stage.rounds ? 'in-round' : 'open'
  const cap = stageAttemptCap(stage, st)
  // a reviewer changes no files, so the owner decides whether another agent repairs the work.
  const needsRepair =
    run.oneOff !== null &&
    !stageUsesHandoffs(stage) &&
    atWork?.role === 'check' &&
    currentBrokenProof(st).length > 0
  run.revision += 1
  run.updatedAt = nowIso
  runs.commitRun(run, expectedRevision)
  const advice = asksForReviewer
    ? null
    : await consultStageReferee(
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
        [stalledStageBody(stage, advice), changed].filter(Boolean).join('\n'),
        [],
        nowIso,
        binding
      )
    } catch (error) {
      console.error('Could not ask about a stalled stage', run.runId, stage.id, error)
    }
  }
  if (!asksForReviewer && (st.attempts >= cap || needsRepair)) {
    await fileStageDecision(
      runs,
      scope,
      run,
      stage,
      'attempts-exhausted',
      [
        `Stage failed verification after ${st.attempts} attempt(s).`,
        ...currentBrokenProof(st).map((broken) => brokenProofText(run, broken)),
        changed
      ]
        .filter(Boolean)
        .join(' '),
      [],
      nowIso,
      binding
    )
  }
  return { outcome: 'failed', run: advice ? runs.getRun(run.projectKey, run.runId) : run }
}
