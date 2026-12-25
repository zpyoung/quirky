import { canonicalJson } from '@quirky/plugin-sdk/canonical-json'
import {
  configurationDigest,
  decisionReason,
  type DecisionReason
} from '../evidence/evidence-records'
import {
  approvalsFor,
  exposedRuns,
  exposureReasons,
  isInFlight,
  refused,
  stop,
  wrongPhase,
  type EventOf,
  type Move
} from './deployment-move'
import { stateEvidence, type DeploymentState } from './deployment-state'
import { isReviewed, outcomeProblems, type LiveOutcome } from './live-outcome'
import { assessPromotion, type PromotionAssessment } from './promotion-criteria'
import { drawProblem } from './run-assignment'
import { promoteCommand } from './selection-command'
import { evidenceStopReasons, stopReasons } from './stop-conditions'

/**
 * Taken in every phase after the start was sent: a run drawn before the restore landed used the
 * candidate too. A draw that breaks the approved terms is recorded as it happened and ends the trial.
 */
export function recordAssignment(state: DeploymentState, event: EventOf<'assigned'>): Move {
  const { deployment, phase, selection, trialStartedAt, stoppedAt } = state
  const { assignment, at } = event
  const { runId, deploymentId } = assignment
  if (phase === 'draft' || phase === 'shadow' || phase === 'cancelled') {
    return wrongPhase(phase)
  }
  if (deploymentId !== deployment.id) {
    return refused(decisionReason('assignment_other_deployment', deploymentId))
  }
  const stored = state.assignments.find((entry) => entry.runId === runId)
  if (stored) {
    return canonicalJson(stored) === canonicalJson(assignment)
      ? { unchanged: stored.reasons, isReplay: true }
      : refused(decisionReason('run_conflict', runId))
  }
  const problem = drawProblem(
    deployment,
    trialStartedAt,
    assignment,
    state.assignments,
    countReviewed(state)
  )
  const change = {
    assignments: [...state.assignments, assignment],
    exposedRunIds:
      stoppedAt !== null && assignment.arm === 'candidate'
        ? [...state.exposedRunIds, runId]
        : state.exposedRunIds
  }
  if (problem && selection && stoppedAt === null) {
    const move = stop({ ...state, ...change }, selection, at, [problem])
    return 'change' in move ? { ...move, change: { ...change, ...move.change } } : move
  }
  return { change, reasons: problem ? [problem] : assignment.reasons }
}

/** Candidate runs with at least one outcome that shows how their mandatory checks went. */
export function countReviewed({
  deployment,
  assignments,
  outcomes
}: Pick<DeploymentState, 'deployment' | 'assignments' | 'outcomes'>): number {
  const assignedAt = new Map(
    assignments.flatMap((entry) =>
      entry.arm === 'candidate' ? [[entry.runId, entry.assignedAt]] : []
    )
  )
  const reviewed = outcomes.flatMap(({ outcome }) => {
    const at = assignedAt.get(outcome.runId)
    return at !== undefined && isReviewed(outcome, at, deployment.constraints)
      ? [outcome.runId]
      : []
  })
  return new Set(reviewed).size
}

/** What a report adds, and why some of it can't be recorded. A repeat is in neither. */
export function sortReport(
  { deployment, assignments, outcomes }: DeploymentState,
  report: readonly LiveOutcome[],
  now: number
): { fresh: LiveOutcome[]; problems: DecisionReason[] } {
  const assignmentOf = new Map(assignments.map((entry) => [entry.runId, entry]))
  const known = new Map(outcomes.map(({ outcome }) => [outcome.outcomeId, outcome]))
  const recorded = Map.groupBy(outcomes, ({ outcome }) => outcome.runId)
  const metricIds = deployment.metrics.map(({ id }) => id)
  const constraintIds = [...deployment.constraints, ...deployment.rollbackTriggers]
  const fresh: LiveOutcome[] = []
  const problems: DecisionReason[] = []
  for (const outcome of report) {
    const { runId, outcomeId } = outcome
    const assignment = assignmentOf.get(runId)
    const earlier = known.get(outcomeId)
    if (!assignment || assignment.arm === 'excluded') {
      problems.push(decisionReason(assignment ? 'run_excluded' : 'run_not_assigned', runId))
    } else if (earlier) {
      if (canonicalJson(earlier) !== canonicalJson(outcome)) {
        problems.push(decisionReason('outcome_conflict', outcomeId, [outcomeId]))
      }
    } else {
      const ofRun = recorded.get(runId) ?? []
      const { assignedAt } = assignment
      const own = outcomeProblems({
        outcome,
        assignedAt,
        metricIds,
        constraintIds,
        recorded: ofRun,
        now
      })
      problems.push(...own)
      if (own.length === 0) {
        fresh.push(outcome)
        known.set(outcomeId, outcome)
        recorded.set(runId, [...ofRun, { outcome, recordedAt: now, isLate: false }])
      }
    }
  }
  return { fresh, problems }
}

/** All or none. However many there are, the evidence is weighed once. */
export function recordOutcomes(state: DeploymentState, event: EventOf<'outcomes'>): Move {
  const { deployment, selection, phase, stoppedAt } = state
  const { at } = event
  const { fresh, problems } = sortReport(state, event.outcomes, at)
  if (problems.length > 0) {
    return refused(...problems)
  }
  const code = stoppedAt === null ? 'outcome_recorded' : 'late_outcome'
  const reasons = event.outcomes.map(({ runId, outcomeId }) =>
    decisionReason(code, runId, [outcomeId])
  )
  if (fresh.length === 0) {
    return { unchanged: reasons, isReplay: true }
  }
  const outcomes = [
    ...state.outcomes,
    ...fresh.map((outcome) => ({ outcome, recordedAt: at, isLate: stoppedAt !== null }))
  ]
  const causes = evidenceStopReasons(deployment, phase, stateEvidence({ ...state, outcomes }, at))
  if (causes.length > 0 && selection) {
    const move = stop(state, selection, at, causes)
    return 'change' in move ? { ...move, change: { ...move.change, outcomes } } : move
  }
  return { change: { outcomes }, reasons }
}

function currentStopReasons(
  state: DeploymentState,
  { selection, usage, providers, at }: EventOf<'check' | 'promote'>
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
  if (!['shadow', 'starting-limited', 'limited', 'promoting', 'promoted'].includes(phase)) {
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

/** The edit stays, so nothing is sent. The candidate is no longer in service here. */
export function edited(state: DeploymentState, { selection, at }: EventOf<'edited'>): Move {
  if (state.phase !== 'promoted') {
    return wrongPhase(state.phase)
  }
  const reasons = [
    decisionReason('selection_edited_elsewhere', configurationDigest(selection.active)),
    ...exposureReasons(state)
  ]
  return {
    change: {
      phase: 'rolled-back',
      selection,
      command: null,
      stoppedAt: at,
      exposedRunIds: exposedRuns(state),
      reasons
    },
    reasons
  }
}

export function endByActor(
  state: DeploymentState,
  event: EventOf<'rollback' | 'disable' | 'cancel'>
): Move {
  const { phase, selection } = state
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
  return type === 'cancel' || !canRestore || selection === null
    ? wrongPhase(phase)
    : stop(state, selection, at, causes)
}
