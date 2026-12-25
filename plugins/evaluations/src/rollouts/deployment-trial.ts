import { canonicalJson } from '@quirky/plugin-sdk/canonical-json'
import { decisionReason, type DecisionReason } from '../evidence/evidence-records'
import {
  approvalsFor,
  isInFlight,
  refused,
  stop,
  wrongPhase,
  type EventOf,
  type Move
} from './deployment-move'
import { stateEvidence, type DeploymentState } from './deployment-state'
import { outcomeProblems } from './live-outcome'
import { assessPromotion, type PromotionAssessment } from './promotion-criteria'
import { assignRun, reassignToPrior, type Assignment } from './run-assignment'
import { promoteCommand } from './selection-command'
import { evidenceStopReasons, stopReasons } from './stop-conditions'

function reassign(state: DeploymentState, stored: Assignment, at: number): Move {
  const assignment = reassignToPrior(state.deployment, stored, at)
  return {
    change: {
      assignments: state.assignments.map((entry) => (entry === stored ? assignment : entry)),
      exposedRunIds: state.exposedRunIds.filter((runId) => runId !== stored.runId)
    },
    reasons: assignment.reasons,
    assignment
  }
}

export function assign(state: DeploymentState, event: EventOf<'assign'>): Move {
  const { deployment, phase, assignments, trialStartedAt } = state
  const { run, selection, at, otherTrials } = event
  const stored = assignments.find(({ runId }) => runId === run.runId)
  if (stored && stored.taskId !== run.taskId) {
    return refused(decisionReason('run_conflict', run.runId))
  }
  if (stored) {
    // an outcome proves a launch, whatever the owner says
    const isLaunched =
      run.isStarted || state.outcomes.some(({ outcome }) => outcome.runId === run.runId)
    return stored.arm === 'candidate' && state.stoppedAt !== null && !isLaunched
      ? reassign(state, stored, at)
      : { unchanged: stored.reasons, isReplay: true, assignment: stored }
  }
  if (phase !== 'limited' || trialStartedAt === null) {
    return refused(decisionReason('assignments_stopped', phase))
  }
  const causes = currentStopReasons(state, event)
  if (causes.length > 0) {
    return stop(state, selection, at, causes)
  }
  const ofTask = (entries: readonly Assignment[]): Assignment[] =>
    entries.filter(({ taskId }) => taskId === run.taskId)
  const { assignment } = assignRun({
    deployment,
    trialStartedAt,
    selection,
    run,
    existing: null,
    earlierForTask: ofTask(assignments),
    otherTrials: otherTrials && ofTask(otherTrials),
    candidateRuns: assignments.filter(({ arm }) => arm === 'candidate').length,
    now: at
  })
  return {
    change: { selection, assignments: [...assignments, assignment] },
    reasons: assignment.reasons,
    assignment
  }
}

export function recordOutcome(state: DeploymentState, { outcome, at }: EventOf<'outcome'>): Move {
  const { deployment, assignments, selection, phase } = state
  const assignment = assignments.find(({ runId }) => runId === outcome.runId)
  if (!assignment || assignment.arm === 'excluded') {
    return refused(decisionReason(assignment ? 'run_excluded' : 'run_not_assigned', outcome.runId))
  }
  const recorded = state.outcomes.find((entry) => entry.outcome.outcomeId === outcome.outcomeId)
  if (recorded && canonicalJson(recorded.outcome) === canonicalJson(outcome)) {
    const reasons = [decisionReason('outcome_recorded', outcome.runId, [outcome.outcomeId])]
    return { unchanged: reasons, isReplay: true }
  }
  const problems = outcomeProblems({
    outcome,
    assignedAt: assignment.assignedAt,
    metricIds: deployment.metrics.map(({ id }) => id),
    constraintIds: [...deployment.constraints, ...deployment.rollbackTriggers],
    recorded: state.outcomes,
    now: at
  })
  if (problems.length > 0) {
    return refused(...problems)
  }
  const outcomes = [
    ...state.outcomes,
    { outcome, recordedAt: at, isLate: state.stoppedAt !== null }
  ]
  const causes = evidenceStopReasons(deployment, phase, stateEvidence({ ...state, outcomes }, at))
  if (causes.length > 0 && selection) {
    const move = stop(state, selection, at, causes)
    return 'change' in move ? { ...move, change: { ...move.change, outcomes } } : move
  }
  const code = state.stoppedAt === null ? 'outcome_recorded' : 'late_outcome'
  return {
    change: { outcomes },
    reasons: [decisionReason(code, outcome.runId, [outcome.outcomeId])]
  }
}

function currentStopReasons(
  state: DeploymentState,
  { selection, usage, providers, at }: EventOf<'assign' | 'check' | 'promote'>
): DecisionReason[] {
  const { deployment, phase, approvals, evaluators, evidenceAt } = state
  return stopReasons({
    deployment,
    phase,
    approvals,
    evaluators,
    evidenceAt,
    evidence: stateEvidence(state, at),
    usage,
    providers,
    selection,
    now: at
  })
}

/** Exposure, evidence by arm, open follow-up and what blocks a promotion. Null before a trial. */
export function promotionStatus(
  state: DeploymentState,
  reasonsToStop: readonly DecisionReason[],
  now: number
): PromotionAssessment | null {
  const { deployment, trialStartedAt } = state
  return trialStartedAt === null
    ? null
    : assessPromotion({
        deployment,
        trialStartedAt,
        evidence: stateEvidence(state, now),
        reasonsToStop,
        now
      })
}

export function check(state: DeploymentState, event: EventOf<'check'>): Move {
  const { phase } = state
  const { selection, at } = event
  if (!['shadow', 'limited', 'promoting', 'promoted'].includes(phase)) {
    return wrongPhase(phase)
  }
  const causes = currentStopReasons(state, event)
  if (phase === 'shadow' && causes.length > 0) {
    return { change: { phase: 'cancelled', selection, reasons: causes }, reasons: causes }
  }
  if (causes.length > 0) {
    return stop(state, selection, at, causes)
  }
  const assessment = phase === 'limited' ? promotionStatus(state, [], at) : null
  if (assessment?.status === 'retain-prior') {
    return stop(state, selection, at, [decisionReason('trial_inconclusive'), ...assessment.reasons])
  }
  const reasons = assessment?.reasons ?? [decisionReason('no_stop_reason')]
  // checks repeat for as long as a deployment lives, so only a new selection is worth an entry
  return canonicalJson(state.selection) === canonicalJson(selection)
    ? { unchanged: reasons, isReplay: false }
    : { change: { selection }, reasons }
}

export function promote(state: DeploymentState, event: EventOf<'promote'>): Move {
  const { deployment, phase, trialStartedAt } = state
  const { selection, at } = event
  if (phase !== 'limited' || trialStartedAt === null) {
    return wrongPhase(phase)
  }
  const causes = currentStopReasons(state, event)
  if (causes.length > 0) {
    return stop(state, selection, at, causes)
  }
  const assessment = promotionStatus(state, [], at)
  const evidenceAt = state.outcomes.reduce(
    (latest, { recordedAt }) => Math.max(latest, recordedAt),
    trialStartedAt + deployment.observationWindowMs
  )
  const approvals = approvalsFor(state, 'promotion', selection, at, { notBefore: evidenceAt })
  const problems = [
    ...(assessment?.status === 'promotable' ? [] : (assessment?.reasons ?? [])),
    ...approvals.problems
  ]
  if (problems.length > 0) {
    return refused(...problems)
  }
  const command = promoteCommand(deployment, selection)
  const reasons = [
    ...(assessment?.reasons ?? []),
    decisionReason('promotion_approved', null, approvals.ids)
  ]
  return {
    change: { phase: 'promoting', selection, evidenceAt, promotedAt: at, command, reasons },
    reasons,
    command
  }
}

export function endByActor(
  state: DeploymentState,
  event: EventOf<'rollback' | 'disable' | 'cancel'>
): Move {
  const { phase } = state
  const { type, actor, at } = event
  const causes = [
    decisionReason(
      type === 'rollback' ? 'manual_rollback' : type === 'disable' ? 'disabled' : 'cancelled',
      actor.id
    )
  ]
  if (phase === 'draft' || phase === 'shadow') {
    return type === 'rollback'
      ? wrongPhase(phase)
      : { change: { phase: 'cancelled', reasons: causes }, reasons: causes }
  }
  const canRestore =
    phase === 'limited' || isInFlight(state) || (phase === 'promoted' && type === 'rollback')
  return type === 'cancel' || !canRestore
    ? wrongPhase(phase)
    : stop(state, event.selection, at, causes)
}
