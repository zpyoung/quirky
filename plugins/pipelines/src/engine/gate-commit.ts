import type { RefereeProvider } from '@quirky/plugin-sdk/referee'
import type { PipelineStage } from '../domain/pipeline-schema'
import { stageUsesHandoffs } from '../domain/stage-sides'
import { isUnconfirmedHeadMismatch } from '../gates/draft-pr-member-result'
import type { GateEvaluationSummary, GateExecutionPorts } from '../gates/gate-evaluator'
import { lockDeclaredTest } from '../gates/locked-test'
import { brokenProofText, currentBrokenProof } from './broken-proof'
import type { PipelineRunRecord, StageOutputSnapshot } from './run-state'
import type { PipelineRunStore } from './run-store'
import type { WorkstreamsScopePort } from './scope-port'
import { createSkipFactCollector, readFreshScopeSnapshot } from './skip-facts'
import { stageAttemptCap } from './stage-attempt-cap'
import { stageApprovalBody } from './stage-approval-text'
import { fileStageDecision } from './stage-decision-filing'
import type { StageProofBinding } from './stage-proof'
import { consultStageReferee, stalledStageBody } from './stage-referee'
import {
  finalizeTerminalRun,
  openNextEligibleStage,
  openNextEligibleStageWithSkips,
  reportRunMilestone
} from './stage-open'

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
  /** When supplied, stages after this one are opened with automatic skips from host facts. */
  gates?: GateExecutionPorts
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
    const nextStage = run.definition.stages[idx + 1]
    const maySkipLater =
      nextStage !== undefined && !nextStage.required && nextStage.skipConditions.length > 0
    let nextStatus: 'running' | 'completed'
    if (maySkipLater && deps.gates) {
      const fresh = await readFreshScopeSnapshot(scope, run)
      if (fresh) {
        const backup = structuredClone(run)
        const collector = createSkipFactCollector({
          run,
          members: fresh.members,
          gates: deps.gates,
          operationSalt: `${run.runId}:gate:${expectedRevision}:${stage.id}`
        })
        nextStatus = await openNextEligibleStageWithSkips(
          run,
          idx + 1,
          st.startingCommitByMember,
          (later) => collector.evaluateStage(later),
          nowIso
        )
        const freshAfter = await readFreshScopeSnapshot(scope, run)
        const stored = runs.getRun(run.projectKey, run.runId)
        if (!freshAfter || !stored || stored.revision !== expectedRevision) {
          Object.assign(run, backup)
          nextStatus = openNextEligibleStage(
            run,
            idx + 1,
            backup.stages[stage.id]!.startingCommitByMember,
            undefined,
            nowIso
          )
        }
      } else {
        nextStatus = openNextEligibleStage(
          run,
          idx + 1,
          st.startingCommitByMember,
          undefined,
          nowIso
        )
      }
    } else {
      nextStatus = openNextEligibleStage(run, idx + 1, st.startingCommitByMember, undefined, nowIso)
    }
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
