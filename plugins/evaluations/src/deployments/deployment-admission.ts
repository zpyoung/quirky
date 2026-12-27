import { decisionReason, type DecisionReason } from '../evidence/evidence-records'
import type { EvaluationVerdict } from '../evidence/evaluation-verdict'
import type { StateKey } from '../records/evaluation-records'
import type { DeploymentPlan } from './deployment-plan'
import { qualificationBlockers } from './qualification'
import type { DeploymentState } from './deployment-store'

/**
 * Dry-run admission gate and immediate off switch for live deployments (FAB-81). This owns no
 * eligibility policy of its own: the verdict checks are `qualificationBlockers`, and the durable
 * lifecycle stays in `deployment-store`. What this adds is the part the store cannot do while
 * its database is unreachable: a process-local latch checked before any snapshot is trusted,
 * one pending admission per deployment, and idempotent cancel/reconnect by operation ID.
 * A dry run never enables a deployment, assigns a unit or spends a micro; it only decides.
 */
export type AdmissionSnapshot = {
  plan: DeploymentPlan
  phase: DeploymentState['phase']
  qualified: boolean
  liveApprovedAt: number | null
  spentKnownMicros: number
  providersDigest: string | null
}

export function snapshotOf(state: DeploymentState): AdmissionSnapshot {
  return {
    plan: state.plan,
    phase: state.phase,
    qualified: state.qualified !== null,
    liveApprovedAt: state.liveApproved?.at ?? null,
    spentKnownMicros: state.spentKnownMicros,
    providersDigest: state.providersDigest
  }
}

export const liveAdmissionKey = (projectKey: string, deploymentId: string): string =>
  `${projectKey}/${deploymentId}`

export const admissionKeyOf = (key: StateKey): string =>
  liveAdmissionKey(key.projectKey, key.stateId)

export type AdmissionRequest = {
  admissionKey: string
  deploymentId: string
  unitId: string
  operationId: string
  /** Null is an unverifiable clock: no admission. */
  now: number | null
  /** The caller's current provider observation. Null is unknown: no live admission. */
  providersNow: string | null
  /** True while an owner correction owns the unit, null while unknown: both refuse. */
  hasActiveCorrection: boolean | null
  verdict: EvaluationVerdict | null
  /** Null when the store could not be read: fail closed, never admit on a stale snapshot. */
  snapshot: AdmissionSnapshot | null
}

export type AdmissionDecision = {
  ok: boolean
  isNew: boolean
  reasons: DecisionReason[]
  remainingCostMicros: number | null
}

type Admitted = { unitId: string; remainingCostMicros: number }

const refused = (reason: DecisionReason): AdmissionDecision => ({
  ok: false,
  isNew: true,
  reasons: [reason],
  remainingCostMicros: null
})

export function createDeploymentAdmission() {
  const disabled = new Set<string>()
  const pending = new Map<string, { operationId: string } & Admitted>()
  const settled = new Map<string, { unitId: string; remainingCostMicros: number } | 'cancelled'>()

  const operationKey = (request: AdmissionRequest): string =>
    `${request.admissionKey}/${request.operationId}`

  function admit(request: AdmissionRequest): AdmissionDecision {
    const {
      admissionKey,
      deploymentId,
      unitId,
      now,
      providersNow,
      hasActiveCorrection,
      verdict,
      snapshot
    } = request
    // The latch is consulted first: an immediate off holds even with no readable snapshot.
    if (disabled.has(admissionKey)) {
      return refused(decisionReason('deployment_disabled', deploymentId))
    }
    const prior = settled.get(operationKey(request))
    if (prior === 'cancelled') {
      return refused(decisionReason('deployment_stopped', unitId))
    }
    if (prior !== undefined) {
      return prior.unitId === unitId
        ? { ok: true, isNew: false, reasons: [], remainingCostMicros: prior.remainingCostMicros }
        : refused(decisionReason('deployment_active_time_unknown', unitId))
    }
    if (pending.has(admissionKey)) {
      return refused(decisionReason('deployment_active_time_unknown', unitId))
    }
    if (snapshot === null) {
      return refused(decisionReason('deployment_unknown', deploymentId))
    }
    if (now === null) {
      return refused(decisionReason('deployment_active_time_unknown', deploymentId))
    }
    if (hasActiveCorrection !== false) {
      return refused(decisionReason('deployment_active_correction', unitId))
    }
    if (snapshot.phase === 'stopped' || snapshot.phase === 'rolled-back') {
      return refused(decisionReason('deployment_stopped', unitId))
    }
    if (!snapshot.qualified) {
      return refused(decisionReason('deployment_not_qualified', deploymentId))
    }
    if (verdict === null) {
      return refused(decisionReason('deployment_unknown', deploymentId))
    }
    const blockers = qualificationBlockers(snapshot.plan, verdict, now)
    if (blockers.length > 0) {
      return { ok: false, isNew: true, reasons: blockers, remainingCostMicros: null }
    }
    if (snapshot.phase !== 'trial' || snapshot.liveApprovedAt === null) {
      return refused(decisionReason('deployment_not_approved', unitId))
    }
    if (providersNow === null) {
      return refused(decisionReason('deployment_providers_unknown', deploymentId))
    }
    if (snapshot.providersDigest !== null && providersNow !== snapshot.providersDigest) {
      return refused(decisionReason('deployment_provider_drift', providersNow))
    }
    if (snapshot.spentKnownMicros >= snapshot.plan.budget.costMicros) {
      return refused(
        decisionReason('deployment_budget_exceeded', String(snapshot.spentKnownMicros))
      )
    }
    if (now > snapshot.liveApprovedAt + snapshot.plan.observationWindowMs) {
      return refused(decisionReason('deployment_window_closed', deploymentId))
    }
    const remainingCostMicros = snapshot.plan.budget.costMicros - snapshot.spentKnownMicros
    pending.set(admissionKey, { operationId: request.operationId, unitId, remainingCostMicros })
    settled.set(operationKey(request), { unitId, remainingCostMicros })
    return { ok: true, isNew: true, reasons: [], remainingCostMicros }
  }

  /** Idempotent: the same cancellation, delivered again after a reconnect, changes nothing. */
  function cancel(admissionKey: string, operationId: string): { ok: true; isNew: boolean } {
    const key = `${admissionKey}/${operationId}`
    const isNew = settled.get(key) !== 'cancelled'
    settled.set(key, 'cancelled')
    const held = pending.get(admissionKey)
    if (held?.operationId === operationId) {
      pending.delete(admissionKey)
    }
    return { ok: true, isNew }
  }

  /** Immediate off. Synchronous and database-free; the durable stops remain in the store. */
  function disable(admissionKey: string): void {
    disabled.add(admissionKey)
  }

  const isDisabled = (admissionKey: string): boolean => disabled.has(admissionKey)

  return { admit, cancel, disable, isDisabled }
}

export type DeploymentAdmission = ReturnType<typeof createDeploymentAdmission>

/** The process-wide gate the commands and the store share. A restart clears only the latch. */
export const deploymentAdmission: DeploymentAdmission = createDeploymentAdmission()
