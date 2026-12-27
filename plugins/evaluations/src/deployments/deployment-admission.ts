import { randomUUID } from 'node:crypto'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { canonicalDigest } from '../evidence/canonical-digest'
import {
  decisionReason,
  sha256Schema,
  tokenSchema,
  type DecisionReason
} from '../evidence/evidence-records'
import { evaluationVerdictDigest, type EvaluationVerdict } from '../evidence/evaluation-verdict'
import type { EvaluationRecords, StateKey } from '../records/evaluation-records'
import type { DeploymentPlan } from './deployment-plan'
import { qualificationBlockers } from './qualification'
import { loadDeployment, type DeploymentState } from './deployment-store'

/**
 * Dry-run admission for live deployments (FAB-81), decided and recorded at the execution
 * owner against durable deployment records. No process-local authority lives here: the
 * stopped/rolled-back phase in the store is the off switch, an admitted dry run is a
 * transactional record keyed by the full typed project, operation and plan, and a restart
 * or a neighbouring store can neither revive a refusal nor leak a decision across projects.
 * A dry run enables nothing, assigns nothing and spends nothing; it only decides, and the
 * label travels with every decision the commands return.
 */
const ADMISSION_KIND = 'deployment-admission'

const admissionKey = (projectKey: string, operationId: string): StateKey => ({
  projectKey,
  kind: ADMISSION_KIND,
  stateId: operationId
})

export type AdmissionSnapshot = {
  deploymentId: string
  plan: DeploymentPlan
  phase: DeploymentState['phase']
  qualifiedVerdictId: string | null
  qualifiedVerdictDigest: string | null
  liveApprovedAt: number | null
  spentKnownMicros: number
  providersDigest: string | null
  hasPendingAssignment: boolean
}

export function snapshotOf(state: DeploymentState): AdmissionSnapshot {
  return {
    deploymentId: state.deploymentId,
    plan: state.plan,
    phase: state.phase,
    qualifiedVerdictId: state.qualified?.verdictId ?? null,
    qualifiedVerdictDigest: state.qualified?.verdictDigest ?? null,
    liveApprovedAt: state.liveApproved?.at ?? null,
    spentKnownMicros: state.spentKnownMicros,
    providersDigest: state.providersDigest,
    hasPendingAssignment: state.assignments.some(
      (entry) => entry.outcome === null && entry.arm !== 'shadow'
    )
  }
}

export type AdmissionRequest = {
  unitId: string
  /** The execution owner's clock, read now. Null is unverifiable: no admission. */
  now: number | null
  /** The execution owner's current provider observation. Null is unknown: no live admission. */
  providersNow: string | null
  /** Observed by the execution owner at decision time. True or unknown both refuse. */
  hasActiveCorrection: boolean | null
  /** The durable host opt-out, read by the owner now. True or unknown both refuse. */
  hostOptedOut: boolean | null
  /** The verdict the owner loaded for the deployment's current qualified ID and digest. */
  verdict: EvaluationVerdict | null
  snapshot: AdmissionSnapshot | null
}

export type AdmissionDecision = {
  ok: boolean
  isNew: boolean
  reasons: DecisionReason[]
  remainingCostMicros: number | null
}

const refused = (reason: DecisionReason): AdmissionDecision => ({
  ok: false,
  isNew: true,
  reasons: [reason],
  remainingCostMicros: null
})

/** Pure gate over a durable snapshot. Eligibility itself stays in `qualificationBlockers`. */
export function decideAdmission(request: AdmissionRequest): AdmissionDecision {
  const { unitId, now, providersNow, hasActiveCorrection, hostOptedOut, verdict, snapshot } =
    request
  if (snapshot === null) {
    return refused(decisionReason('deployment_unknown', unitId))
  }
  const { deploymentId, plan } = snapshot
  if (hostOptedOut !== false) {
    return refused(decisionReason('deployment_disabled', deploymentId))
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
  if (snapshot.qualifiedVerdictId === null || snapshot.qualifiedVerdictDigest === null) {
    return refused(decisionReason('deployment_not_qualified', deploymentId))
  }
  if (verdict === null) {
    return refused(decisionReason('deployment_unknown', snapshot.qualifiedVerdictId))
  }
  if (
    verdict.id !== snapshot.qualifiedVerdictId ||
    evaluationVerdictDigest(verdict) !== snapshot.qualifiedVerdictDigest
  ) {
    return refused(decisionReason('deployment_already_qualified', snapshot.qualifiedVerdictId))
  }
  const blockers = qualificationBlockers(plan, verdict, now)
  if (blockers.length > 0) {
    return { ok: false, isNew: true, reasons: blockers, remainingCostMicros: null }
  }
  if (snapshot.phase !== 'trial' || snapshot.liveApprovedAt === null) {
    return refused(decisionReason('deployment_not_approved', unitId))
  }
  if (snapshot.hasPendingAssignment) {
    return refused(decisionReason('deployment_active_time_unknown', unitId))
  }
  if (providersNow === null) {
    return refused(decisionReason('deployment_providers_unknown', deploymentId))
  }
  if (snapshot.providersDigest !== null && providersNow !== snapshot.providersDigest) {
    return refused(decisionReason('deployment_provider_drift', providersNow))
  }
  if (snapshot.spentKnownMicros >= plan.budget.costMicros) {
    return refused(decisionReason('deployment_budget_exceeded', String(snapshot.spentKnownMicros)))
  }
  if (now > snapshot.liveApprovedAt + plan.observationWindowMs) {
    return refused(decisionReason('deployment_window_closed', deploymentId))
  }
  return {
    ok: true,
    isNew: true,
    reasons: [],
    remainingCostMicros: plan.budget.costMicros - snapshot.spentKnownMicros
  }
}

const count = z.number().int().nonnegative()

const admissionRecordSchema = z.discriminatedUnion('outcome', [
  z.strictObject({
    version: z.literal(1),
    deploymentId: tokenSchema,
    planDigest: sha256Schema,
    unitId: tokenSchema,
    operationId: tokenSchema,
    outcome: z.literal('admitted'),
    remainingCostMicros: count.nullable(),
    at: z.number().int().nonnegative()
  }),
  // A cancel-before-admit tombstone names no unit (`null` below at minting time): there
  // never was one to bind. Cancelling an admitted run keeps the unit it admitted.
  z.strictObject({
    version: z.literal(1),
    deploymentId: tokenSchema,
    planDigest: sha256Schema,
    unitId: tokenSchema.nullable(),
    operationId: tokenSchema,
    outcome: z.literal('cancelled'),
    remainingCostMicros: z.literal(null),
    at: z.number().int().nonnegative()
  })
])

export type AdmissionRecord = z.infer<typeof admissionRecordSchema>

function loadAdmission(records: EvaluationRecords, key: StateKey): AdmissionRecord | null {
  const stored = records.state(key)
  return stored === null ? null : admissionRecordSchema.parse(stored.state)
}

/**
 * Decides and, when admitted, records one dry run inside the deployment's own store
 * transaction. A replay of the same operation for the same unit and plan returns the
 * recorded decision only after every gate has passed again on current durable state, so a
 * cached success can never outlive a stop, an expiry or a verdict change. Refusals are not
 * recorded: fixing the cause and retrying is the recovery, and a refusal spends nothing.
 * Throws when the store is unreachable: no decision is ever made on unread state.
 */
export type RecordRequest = Omit<AdmissionRequest, 'snapshot'> & { operationId: string }

export function recordDryRunAdmission(
  records: EvaluationRecords,
  key: StateKey,
  request: RecordRequest
): AdmissionDecision {
  return records.transaction(() => {
    const loaded = loadDeployment(records, key)
    if (loaded === null) {
      return refused(decisionReason('deployment_unknown', key.stateId))
    }
    const snapshot = snapshotOf(loaded.state)
    const decision = decideAdmission({
      unitId: request.unitId,
      now: request.now,
      providersNow: request.providersNow,
      hasActiveCorrection: request.hasActiveCorrection,
      hostOptedOut: request.hostOptedOut,
      verdict: request.verdict,
      snapshot
    })
    if (!decision.ok || request.now === null) {
      return decision
    }
    const recordKey = admissionKey(key.projectKey, request.operationId)
    const existing = loadAdmission(records, recordKey)
    if (existing !== null) {
      if (
        existing.deploymentId !== key.stateId ||
        existing.planDigest !== loaded.state.planDigest
      ) {
        return refused(decisionReason('deployment_outcome_recorded', request.unitId))
      }
      if (existing.outcome === 'cancelled') {
        return refused(decisionReason('deployment_stopped', request.unitId))
      }
      if (existing.unitId !== request.unitId) {
        return refused(decisionReason('deployment_outcome_recorded', request.unitId))
      }
      return { ...decision, isNew: false, remainingCostMicros: existing.remainingCostMicros }
    }
    const record: AdmissionRecord = {
      version: 1,
      deploymentId: key.stateId,
      planDigest: loaded.state.planDigest,
      unitId: request.unitId,
      operationId: request.operationId,
      outcome: 'admitted',
      remainingCostMicros: decision.remainingCostMicros,
      at: request.now
    }
    records.openState(recordKey, {
      documentDigest: canonicalDigest('deployment-admission', {
        deploymentId: record.deploymentId,
        planDigest: record.planDigest,
        unitId: record.unitId,
        operationId: record.operationId
      }),
      state: record,
      at: request.now
    })
    return decision
  })
}

/**
 * Cancels one dry-run operation durably and idempotently. The tombstone is keyed to the
 * deployment and its plan, so the same operation ID can never be revived for another unit,
 * deployment or plan, in this store or after a restart.
 */
export function cancelDryRunAdmission(
  records: EvaluationRecords,
  key: StateKey,
  operationId: string,
  now: number
): AdmissionDecision {
  return records.transaction(() => {
    const loaded = loadDeployment(records, key)
    if (loaded === null) {
      return refused(decisionReason('deployment_unknown', key.stateId))
    }
    const recordKey = admissionKey(key.projectKey, operationId)
    const stored = records.state(recordKey)
    if (stored === null) {
      records.openState(recordKey, {
        documentDigest: canonicalDigest('deployment-admission', {
          deploymentId: key.stateId,
          planDigest: loaded.state.planDigest,
          unitId: operationId,
          operationId
        }),
        state: {
          version: 1,
          deploymentId: key.stateId,
          planDigest: loaded.state.planDigest,
          unitId: null,
          operationId,
          outcome: 'cancelled',
          remainingCostMicros: null,
          at: now
        } satisfies AdmissionRecord,
        at: now
      })
      return { ok: true, isNew: true, reasons: [], remainingCostMicros: null }
    }
    const existing = admissionRecordSchema.parse(stored.state)
    if (existing.deploymentId !== key.stateId || existing.planDigest !== loaded.state.planDigest) {
      return refused(decisionReason('deployment_outcome_recorded', operationId))
    }
    if (existing.outcome === 'cancelled') {
      return { ok: true, isNew: false, reasons: [], remainingCostMicros: null }
    }
    records.saveState(recordKey, stored.revision, {
      state: {
        version: 1,
        deploymentId: existing.deploymentId,
        planDigest: existing.planDigest,
        unitId: existing.unitId,
        operationId: existing.operationId,
        outcome: 'cancelled',
        remainingCostMicros: null,
        at: now
      } satisfies AdmissionRecord,
      isOpen: true,
      at: now
    })
    return { ok: true, isNew: true, reasons: [], remainingCostMicros: null }
  })
}

/**
 * The durable host-owned opt-out gate. It lives beside the evaluations database in the
 * profile directory, so it survives process restarts and database outages alike: a kill
 * that cannot reach the database still lands here first, atomically, and every later
 * admission reads it back — including in a new process after the store reconnects, where
 * the unprepared database phase may still say `trial`. Keys are the JSON encoding of the
 * typed project and deployment pair, never a concatenated string that could collide.
 * A missing file is an empty gate; an unreadable or malformed one is `null`, which every
 * caller must treat as opted out, never as permission.
 */
export const HOST_OPT_OUT_FILE = 'deployment-admission-opt-out.json'

const hostOptOutSchema = z.strictObject({
  version: z.literal(1),
  optOuts: z.record(z.string(), z.strictObject({ by: z.string(), at: count }))
})

export type HostOptOuts = z.infer<typeof hostOptOutSchema>['optOuts']

export const hostOptOutKey = (projectKey: string, deploymentId: string): string =>
  JSON.stringify([projectKey, deploymentId])

export const isHostOptedOut = (
  optOuts: HostOptOuts,
  projectKey: string,
  deploymentId: string
): boolean => optOuts[hostOptOutKey(projectKey, deploymentId)] !== undefined

/** Null when the gate file exists but cannot be read or trusted: fail closed on null. */
export async function readHostOptOuts(profileDirectory: string): Promise<HostOptOuts | null> {
  let text: string
  try {
    text = await readFile(join(profileDirectory, HOST_OPT_OUT_FILE), 'utf8')
  } catch (error) {
    const isMissing =
      typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
    return isMissing ? {} : null
  }
  const parsed = hostOptOutSchema.safeParse(JSON.parse(text) as unknown)
  return parsed.success ? parsed.data.optOuts : null
}

/** Atomically records one opt-out. False when the durable write did not land. */
export async function writeHostOptOut(
  profileDirectory: string,
  projectKey: string,
  deploymentId: string,
  by: string,
  at: number
): Promise<boolean> {
  const current = (await readHostOptOuts(profileDirectory)) ?? {}
  const next: HostOptOuts = {
    ...current,
    [hostOptOutKey(projectKey, deploymentId)]: { by, at }
  }
  const temporary = join(profileDirectory, `.deployment-admission-opt-out-${randomUUID()}.tmp`)
  try {
    await writeFile(temporary, `${JSON.stringify({ version: 1, optOuts: next })}\n`, 'utf8')
    await rename(temporary, join(profileDirectory, HOST_OPT_OUT_FILE))
    return true
  } catch {
    return false
  }
}
