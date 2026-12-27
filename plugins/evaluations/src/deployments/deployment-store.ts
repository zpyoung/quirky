import { z } from 'zod'
import { canonicalDigest } from '../evidence/canonical-digest'
import {
  actorSchema,
  decisionReason,
  decisionReasonSchema,
  epochMsSchema,
  isSameActor,
  sha256Schema,
  tokenSchema,
  type Actor,
  type DecisionReason
} from '../evidence/evidence-records'
import { evaluationVerdictDigest, type EvaluationVerdict } from '../evidence/evaluation-verdict'
import type { EvaluationRecords, StateKey } from '../records/evaluation-records'
import { deploymentPlanFileSchema, type FrozenDeployment } from './deployment-plan'
import { qualificationBlockers } from './qualification'
import { admissionKeyOf, deploymentAdmission } from './deployment-admission'

export const DEPLOYMENT = 'deployment'

const count = z.number().int().nonnegative()

export const deploymentPlanSchema = deploymentPlanFileSchema.extend({
  candidateDigest: sha256Schema,
  priorDigest: sha256Schema
})

const assignmentSchema = z.strictObject({
  unitId: tokenSchema,
  /** `shadow` reviews without being able to block, steer or change anything live. */
  arm: z.enum(['shadow', 'candidate', 'baseline']),
  at: epochMsSchema,
  providersDigest: sha256Schema.nullable(),
  outcome: z
    .strictObject({
      kind: z.enum(['agree', 'disagree', 'critical', 'passed', 'failed']),
      costMicros: count.nullable(),
      at: epochMsSchema,
      afterRollback: z.boolean()
    })
    .nullable()
})

const eventSchema = z.strictObject({
  type: tokenSchema,
  at: epochMsSchema,
  by: actorSchema,
  subject: z.string().max(512).nullable()
})

export const deploymentStateSchema = z.strictObject({
  version: z.literal(1),
  deploymentId: tokenSchema,
  planDigest: sha256Schema,
  plan: deploymentPlanSchema,
  phase: z.enum(['shadow', 'trial', 'stopped', 'rolled-back']),
  /** The selection new assignments follow. Rollback puts the prior selection back. */
  selectionDigest: sha256Schema,
  qualified: z
    .strictObject({
      verdictId: tokenSchema,
      verdictDigest: sha256Schema,
      by: actorSchema,
      at: epochMsSchema
    })
    .nullable(),
  liveApproved: z.strictObject({ by: actorSchema, at: epochMsSchema }).nullable(),
  providersDigest: sha256Schema.nullable(),
  assignments: z.array(assignmentSchema),
  spentKnownMicros: count,
  unknownOutcomes: count,
  stopReason: decisionReasonSchema.nullable(),
  events: z.array(eventSchema)
})

export type DeploymentState = z.infer<typeof deploymentStateSchema>
export type DeploymentAssignment = DeploymentState['assignments'][number]
export type AssignmentOutcome = NonNullable<DeploymentAssignment['outcome']>

export type DeploymentResult<T> = ({ ok: true } & T) | { ok: false; reasons: DecisionReason[] }

const refused = <T>(reasons: DecisionReason[]): DeploymentResult<T> => ({ ok: false, reasons })

export const deploymentKey = (projectKey: string, deploymentId: string): StateKey => ({
  projectKey,
  kind: DEPLOYMENT,
  stateId: deploymentId
})

export function loadDeployment(
  records: EvaluationRecords,
  key: StateKey
): { state: DeploymentState; revision: number } | null {
  const stored = records.state(key)
  return stored === null
    ? null
    : { state: deploymentStateSchema.parse(stored.state), revision: stored.revision }
}

/**
 * Runs one mutation on a clone. Reasons refuse it, unless `persist` is set: a stop discovered
 * while refusing a new assignment is saved together with the prior selection it restored.
 */
function transact(
  records: EvaluationRecords,
  key: StateKey,
  now: number,
  work: (state: DeploymentState) => { reasons: DecisionReason[]; persist: boolean }
): { ok: true } | { ok: false; reasons: DecisionReason[] } {
  return records.transaction(() => {
    const loaded = loadDeployment(records, key)
    if (loaded === null) {
      return { ok: false as const, reasons: [decisionReason('deployment_unknown', key.stateId)] }
    }
    const state = structuredClone(loaded.state)
    const { reasons, persist } = work(state)
    if (reasons.length > 0 && !persist) {
      return { ok: false as const, reasons }
    }
    records.saveState(key, loaded.revision, { state, isOpen: true, at: now })
    return reasons.length > 0 ? { ok: false as const, reasons } : { ok: true as const }
  })
}

const accepted = { reasons: [] as DecisionReason[], persist: false }
const rejected = (reason: DecisionReason) => ({ reasons: [reason], persist: false })
const rejectedPersisted = (reason: DecisionReason) => ({ reasons: [reason], persist: true })

function recordEvent(
  state: DeploymentState,
  type: string,
  by: Actor,
  now: number,
  subject: string | null
): void {
  state.events.push({ type, by, at: now, subject })
}

function stopNow(
  state: DeploymentState,
  by: Actor,
  now: number,
  reason: DecisionReason,
  type: string
): void {
  if (state.phase === 'rolled-back') {
    return
  }
  state.phase = 'stopped'
  state.selectionDigest = state.plan.priorDigest
  state.stopReason = reason
  recordEvent(state, type, by, now, reason.subject)
}

/** Stop/rollback operators: the reviewer, or any user actor (the command layer's user is the desktop owner). */
function canOperate(by: Actor, state: DeploymentState): boolean {
  return isSameActor(by, state.plan.reviewer.actor) || by.kind === 'user'
}

/**
 * Wall-clock assignment-to-outcome elapsed sum: a conservative bound on active time, never
 * measured active time itself. Null when an outcome predates its assignment (unverifiable).
 */
function elapsedBoundMs(state: DeploymentState): number | null {
  let total = 0
  for (const assignment of state.assignments) {
    if (assignment.outcome === null) {
      continue
    }
    const elapsed = assignment.outcome.at - assignment.at
    if (Math.sign(elapsed) === -1) {
      return null
    }
    total += elapsed
  }
  return total
}

/** Why the active-time allowance bars a new admission, or null when it still admits. */
function activeAllowanceProblem(state: DeploymentState, subject: string): DecisionReason | null {
  const activeMs = elapsedBoundMs(state)
  if (activeMs === null) {
    return decisionReason('deployment_active_time_unknown', subject)
  }
  return activeMs >= state.plan.budget.activeMs
    ? decisionReason('deployment_budget_exceeded', String(activeMs))
    : null
}

const notOperator = (by: Actor): DecisionReason => ({
  code: 'deployment_not_reviewer',
  subject: by.id,
  evidenceIds: []
})

/**
 * Opens a deployment in shadow. Opening changes no selection and starts nothing. When the
 * providers the evidence was measured under are known (`providersDigest`), they are pinned:
 * assignments under any other providers are drift, and assignments that record none are refused.
 */
export function openDeployment(
  records: EvaluationRecords,
  projectKey: string,
  frozen: FrozenDeployment,
  now: number,
  providersDigest: string | null = null
): DeploymentResult<{ isNew: boolean }> {
  const { plan, digest } = frozen
  const key = deploymentKey(projectKey, plan.deploymentId)
  return records.transaction(() => {
    const existing = records.state(key)
    if (existing !== null) {
      if (existing.documentDigest !== digest) {
        return refused([
          { code: 'deployment_changed', subject: plan.deploymentId, evidenceIds: [] }
        ])
      }
      // The original open pin is kept separate from the qualification pin (state.providersDigest,
      // set at qualification): replaying the exact original open stays idempotent after
      // qualification, and the original pin can never change. An unreadable opening record
      // (no opened event) does not pass.
      const opened = loadDeployment(records, key)?.state
      const opening = opened?.events.find(({ type }) => type === 'opened')
      if (opening === undefined || opening.subject !== providersDigest) {
        return refused([
          decisionReason(
            'deployment_provider_drift',
            opening?.subject ?? providersDigest ?? plan.deploymentId
          )
        ])
      }
      return { ok: true as const, isNew: false }
    }
    // One active authority per scoped prior selection and scoring, whatever candidate it
    // targets: differing candidates for the same prior are competing owners too. A damaged
    // record blocks, never silently overridden.
    for (const otherKey of records.openStates(projectKey, DEPLOYMENT)) {
      let other: DeploymentState | null | undefined
      try {
        other = loadDeployment(records, otherKey)?.state
      } catch {
        return refused([decisionReason('deployment_competing', otherKey.stateId)])
      }
      if (
        other !== undefined &&
        other !== null &&
        (other.phase === 'shadow' || other.phase === 'trial') &&
        other.plan.priorDigest === plan.priorDigest &&
        other.plan.scoring.digest === plan.scoring.digest
      ) {
        return refused([decisionReason('deployment_competing', plan.priorDigest)])
      }
    }
    const state: DeploymentState = {
      version: 1,
      deploymentId: plan.deploymentId,
      planDigest: digest,
      plan,
      phase: 'shadow',
      selectionDigest: plan.priorDigest,
      qualified: null,
      liveApproved: null,
      providersDigest,
      assignments: [],
      spentKnownMicros: 0,
      unknownOutcomes: 0,
      stopReason: null,
      // The opened event subject is the original provider pin, kept apart from the
      // qualification pin so an exact replay of this opening stays idempotent forever.
      events: [{ type: 'opened', by: plan.author, at: now, subject: providersDigest }]
    }
    records.openState(key, { documentDigest: digest, state, at: now })
    return { ok: true as const, isNew: true }
  })
}

export function qualifyDeployment(
  records: EvaluationRecords,
  key: StateKey,
  verdict: EvaluationVerdict,
  by: Actor,
  now: number
): DeploymentResult<{ isNew: boolean }> {
  let isNew = true
  const done = transact(records, key, now, (state) => {
    if (!isSameActor(by, state.plan.reviewer.actor)) {
      return rejected({ code: 'deployment_not_reviewer', subject: by.id, evidenceIds: [] })
    }
    const digest = evaluationVerdictDigest(verdict)
    if (state.qualified !== null) {
      isNew = state.qualified.verdictDigest !== digest
      return state.qualified.verdictDigest === digest
        ? accepted
        : rejected(decisionReason('deployment_already_qualified', state.qualified.verdictId))
    }
    if (state.phase !== 'shadow') {
      return rejected(decisionReason('deployment_stopped', state.deploymentId))
    }
    const blockers = qualificationBlockers(state.plan, verdict, now)
    if (blockers.length > 0) {
      return { reasons: blockers, persist: false }
    }
    // The verdict's providers become the deployment's pin. Evidence measured under other
    // providers than the ones already pinned does not qualify this deployment.
    const { providers } = verdict.basis
    if (
      state.providersDigest !== null &&
      providers !== null &&
      providers !== state.providersDigest
    ) {
      return rejected(decisionReason('deployment_provider_drift', providers))
    }
    if (providers !== null) {
      state.providersDigest = providers
    }
    state.qualified = { verdictId: verdict.id, verdictDigest: digest, by, at: now }
    recordEvent(state, 'qualified', by, now, verdict.id)
    return accepted
  })
  return done.ok ? { ok: true, isNew } : refuse(done)
}

function refuse<T>(done: { ok: false; reasons: DecisionReason[] }): DeploymentResult<T> {
  return { ok: false, reasons: done.reasons }
}

/** The reviewer's explicit approval of the pinned candidate for a limited live trial. */
export function approveLiveTrial(
  records: EvaluationRecords,
  key: StateKey,
  by: Actor,
  now: number
): DeploymentResult<{ isNew: boolean }> {
  let isNew = true
  const done = transact(records, key, now, (state) => {
    if (!isSameActor(by, state.plan.reviewer.actor)) {
      return rejected({ code: 'deployment_not_reviewer', subject: by.id, evidenceIds: [] })
    }
    if (state.phase === 'trial') {
      isNew = false
      return accepted
    }
    if (deploymentAdmission.isDisabled(admissionKeyOf(key))) {
      return rejected(decisionReason('deployment_disabled', state.deploymentId))
    }
    if (state.phase !== 'shadow') {
      return rejected(decisionReason('deployment_stopped', state.deploymentId))
    }
    if (now > state.plan.reviewer.expiresAt) {
      return rejected(decisionReason('deployment_approval_expired', state.plan.reviewer.decisionId))
    }
    if (state.qualified === null) {
      return rejected(decisionReason('deployment_not_qualified', state.deploymentId))
    }
    state.phase = 'trial'
    state.selectionDigest = state.plan.candidateDigest
    state.liveApproved = { by, at: now }
    recordEvent(state, 'live-approved', by, now, null)
    return accepted
  })
  return done.ok ? { ok: true, isNew } : refuse(done)
}

function bucketOf(deploymentId: string, unitId: string): number {
  const hex = canonicalDigest('deployment-assignment', [deploymentId, unitId]).slice(0, 8)
  return Number.parseInt(hex, 16) % 100
}

/**
 * Pins an assignment before anything is dispatched. A repeat, a retry or a late result for the
 * same unit always finds the arm it started with, even after a rollback.
 */
export function assignUnit(
  records: EvaluationRecords,
  key: StateKey,
  unitId: string,
  by: Actor,
  now: number,
  providersDigest: string | null = null
): DeploymentResult<{ assignment: DeploymentAssignment; isNew: boolean }> {
  let created = false
  const done = transact(records, key, now, (state) => {
    if (state.assignments.some((entry) => entry.unitId === unitId)) {
      return accepted
    }
    if (deploymentAdmission.isDisabled(admissionKeyOf(key))) {
      return rejected(decisionReason('deployment_disabled', unitId))
    }
    if (state.phase === 'stopped' || state.phase === 'rolled-back') {
      return rejected(decisionReason('deployment_stopped', unitId))
    }
    // No new assignment past the approval, the budget or the observation window. Each stop is
    // saved with the refusal, and units already pinned keep their arm.
    if (now > state.plan.reviewer.expiresAt) {
      const reason = decisionReason('deployment_approval_expired', state.plan.reviewer.decisionId)
      stopNow(state, by, now, reason, 'stopped')
      return rejectedPersisted(reason)
    }
    if (state.spentKnownMicros >= state.plan.budget.costMicros) {
      const reason = decisionReason('deployment_budget_exceeded', String(state.spentKnownMicros))
      stopNow(state, by, now, reason, 'stopped')
      return rejectedPersisted(reason)
    }
    // Active-time allowance from retained elapsed evidence; unverifiable means no admission.
    const activeProblem = activeAllowanceProblem(state, state.deploymentId)
    if (activeProblem !== null) {
      stopNow(state, by, now, activeProblem, 'stopped')
      return rejectedPersisted(activeProblem)
    }
    if (
      state.phase === 'trial' &&
      state.liveApproved !== null &&
      now > state.liveApproved.at + state.plan.observationWindowMs
    ) {
      const reason = decisionReason('deployment_window_closed', state.deploymentId)
      stopNow(state, by, now, reason, 'stopped')
      return rejectedPersisted(reason)
    }
    if (
      providersDigest !== null &&
      state.providersDigest !== null &&
      providersDigest !== state.providersDigest
    ) {
      const reason = decisionReason('deployment_provider_drift', providersDigest)
      stopNow(state, by, now, reason, 'stopped')
      return rejectedPersisted(reason)
    }
    // Live (trial) assignments need an authoritative provider observation; refused (not
    // stopped) until retried with one. Non-acting shadow assignments stay usable without.
    if (state.phase === 'trial' && providersDigest === null) {
      return rejected(decisionReason('deployment_providers_unknown', state.deploymentId))
    }
    // Pending live work reserves the rest of the active allowance: its eventual active time
    // is unknown, so no second live unit is admitted beside it under the hard limit.
    if (
      state.phase === 'trial' &&
      state.assignments.some((entry) => entry.outcome === null && entry.arm !== 'shadow')
    ) {
      return rejected(decisionReason('deployment_active_time_unknown', unitId))
    }
    if (state.providersDigest === null) {
      state.providersDigest = providersDigest
    }
    const arm =
      state.phase === 'shadow'
        ? 'shadow'
        : bucketOf(state.deploymentId, unitId) < state.plan.liveTrialPercent
          ? 'candidate'
          : 'baseline'
    state.assignments.push({ unitId, arm, at: now, providersDigest, outcome: null })
    recordEvent(state, 'assigned', by, now, unitId)
    created = true
    return accepted
  })
  if (!done.ok) {
    return refuse(done)
  }
  const assignment = loadDeployment(records, key)?.state.assignments.find(
    (entry) => entry.unitId === unitId
  )
  return assignment
    ? { ok: true, assignment, isNew: created }
    : refused([decisionReason('deployment_unknown', unitId)])
}

/**
 * Records what a shadow or trial unit did. A shadow outcome never blocks or steers live work; it
 * can only stop further assignments. Late outcomes stay visible after a rollback.
 */
export function recordOutcome(
  records: EvaluationRecords,
  key: StateKey,
  unitId: string,
  outcome: { kind: AssignmentOutcome['kind']; costMicros: number | null },
  by: Actor,
  now: number
): DeploymentResult<{ isNew: boolean }> {
  let isNew = true
  const done = transact(records, key, now, (state) => {
    const assignment = state.assignments.find((entry) => entry.unitId === unitId)
    if (!assignment) {
      return rejected(decisionReason('deployment_unknown', unitId))
    }
    if (assignment.outcome !== null) {
      isNew = false
      return assignment.outcome.kind === outcome.kind &&
        assignment.outcome.costMicros === outcome.costMicros
        ? accepted
        : rejected(decisionReason('deployment_outcome_recorded', unitId))
    }
    assignment.outcome = {
      kind: outcome.kind,
      costMicros: outcome.costMicros,
      at: now,
      afterRollback: state.phase === 'rolled-back'
    }
    if (outcome.costMicros === null) {
      state.unknownOutcomes += 1
    } else {
      state.spentKnownMicros += outcome.costMicros
    }
    recordEvent(state, 'outcome', by, now, unitId)
    if (state.phase === 'shadow' || state.phase === 'trial') {
      if (outcome.kind === 'critical') {
        stopNow(state, by, now, decisionReason('deployment_critical_regression', unitId), 'stopped')
      } else if (state.spentKnownMicros >= state.plan.budget.costMicros) {
        stopNow(
          state,
          by,
          now,
          decisionReason('deployment_budget_exceeded', String(state.spentKnownMicros)),
          'stopped'
        )
      } else {
        // Outcome stays on record; unverifiable or exhausted active time stops admissions.
        const activeProblem = activeAllowanceProblem(state, unitId)
        if (activeProblem !== null) {
          stopNow(state, by, now, activeProblem, 'stopped')
        }
      }
    }
    return accepted
  })
  return done.ok ? { ok: true, isNew } : refuse(done)
}

/**
 * Restores the prior selection for future assignments, once. In-flight units keep their pinned
 * arm, late outcomes stay on record, and nothing already delivered is claimed undone.
 */
export function rollbackDeployment(
  records: EvaluationRecords,
  key: StateKey,
  by: Actor,
  now: number
): DeploymentResult<{ isNew: boolean }> {
  let isNew = true
  const done = transact(records, key, now, (state) => {
    if (!canOperate(by, state)) {
      return rejected(notOperator(by))
    }
    if (state.phase === 'rolled-back') {
      isNew = false
      return accepted
    }
    state.phase = 'rolled-back'
    state.selectionDigest = state.plan.priorDigest
    recordEvent(state, 'rolled-back', by, now, null)
    deploymentAdmission.disable(admissionKeyOf(key))
    return accepted
  })
  return done.ok ? { ok: true, isNew } : refuse(done)
}

/** Stops new assignments without touching ordinary pipelines. */
export function stopDeployment(
  records: EvaluationRecords,
  key: StateKey,
  by: Actor,
  now: number
): DeploymentResult<{ isNew: boolean }> {
  let isNew = true
  const done = transact(records, key, now, (state) => {
    if (!canOperate(by, state)) {
      return rejected(notOperator(by))
    }
    if (state.phase === 'rolled-back') {
      isNew = false
      return accepted
    }
    isNew = state.phase !== 'stopped'
    stopNow(state, by, now, decisionReason('deployment_disabled', state.deploymentId), 'stopped')
    deploymentAdmission.disable(admissionKeyOf(key))
    return accepted
  })
  return done.ok ? { ok: true, isNew } : refuse(done)
}
