import { randomUUID } from 'node:crypto'
import { link, lstat, readFile, rm, stat, writeFile } from 'node:fs/promises'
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
import { observationProblems, type CurrentProviderObservation } from './deployment-observation'
import { qualificationBlockers, withdrawalBlockers } from './qualification'
import type { DeploymentState } from './deployment-state'
import { loadDeployment } from './deployment-store'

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
  /** The bound current-provider observation, rechecked against durable records inside
   * the recording transaction. Null is unknown: no live admission, and production
   * callers abstain because no granted probe attests current provider identity. */
  observation: CurrentProviderObservation | null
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
  const { unitId, now, observation, hasActiveCorrection, hostOptedOut, verdict, snapshot } = request
  if (snapshot === null) {
    return refused(decisionReason('deployment_unknown', unitId))
  }
  const { deploymentId, plan } = snapshot
  if (hostOptedOut !== false) {
    return refused(decisionReason('deployment_disabled', deploymentId))
  }
  if (now === null || !Number.isFinite(now) || !Number.isInteger(now) || now < 0) {
    return refused(decisionReason('deployment_active_time_unknown', deploymentId))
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
  if (observation === null) {
    return refused(decisionReason('deployment_providers_unknown', deploymentId))
  }
  if (
    !Number.isFinite(observation.observedAt) ||
    !Number.isInteger(observation.observedAt) ||
    observation.observedAt < 0
  ) {
    return refused(decisionReason('deployment_providers_unknown', deploymentId))
  }
  if (
    observation.verdictId !== snapshot.qualifiedVerdictId ||
    observation.verdictDigest !== snapshot.qualifiedVerdictDigest
  ) {
    return refused(decisionReason('deployment_provider_drift', observation.bindingDigest))
  }
  // The exact approved pin is never replaced by the binding checks: evidence measured
  // under other providers, or an observation minted for another pin, is drift.
  if (
    verdict.basis.providers === null ||
    verdict.basis.providers !== snapshot.providersDigest ||
    observation.providersDigest !== snapshot.providersDigest
  ) {
    return refused(decisionReason('deployment_provider_drift', observation.providersDigest))
  }
  if (hasActiveCorrection !== false) {
    return refused(decisionReason('deployment_active_correction', unitId))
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
      observation: request.observation,
      hasActiveCorrection: request.hasActiveCorrection,
      hostOptedOut: request.hostOptedOut,
      verdict: request.verdict,
      snapshot
    })
    if (!decision.ok || request.now === null) {
      return decision
    }
    // Atomic recheck inside this transaction: the binding behind the observation must
    // still stand in durable records now, so a stale or fabricated claim, a binding
    // disabled or replaced after minting, and a replay after expiry all refuse here.
    const problems = [
      ...(request.verdict ? withdrawalBlockers(records, key.projectKey, request.verdict) : []),
      ...observationProblems(
        records,
        key.projectKey,
        request.observation,
        snapshot.providersDigest,
        request.now
      )
    ]
    if (problems.length > 0) {
      return { ok: false, isNew: true, reasons: problems, remainingCostMicros: null }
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
 * The durable host-owned opt-out gate: one immutable marker file per canonical
 * project+deployment tuple, beside the evaluations database in the profile directory.
 * The filename is the canonical digest of the tuple, so no caller-supplied string can
 * escape the directory or collide across projects. Markers are create-only and written
 * atomically (temp file, then hard link): concurrent kills for different deployments
 * can never overwrite each other. Reads fail closed: `false` means the marker is
 * verifiably absent under a reachable profile directory — a removed directory or a
 * dangling marker link is `null`, never absence. Malformed, mismatched, linked or
 * unreadable markers read as `null`, which every caller must treat as opted out,
 * never as permission, and a write never reports success over an untrusted marker.
 * No shared document
 * is ever read-modify-written, so no disablement can be lost or silently erased.
 */
const hostOptOutMarkerSchema = z.strictObject({
  version: z.literal(1),
  projectKey: z.string().min(1),
  deploymentId: tokenSchema,
  by: z.string().min(1),
  at: count
})

export const hostOptOutMarkerPath = (
  profileDirectory: string,
  projectKey: string,
  deploymentId: string
): string =>
  join(
    profileDirectory,
    `deployment-opt-out-${canonicalDigest('deployment-opt-out', [projectKey, deploymentId])}.json`
  )

const errorCode = (error: unknown, code: string): boolean =>
  typeof error === 'object' && error !== null && 'code' in error && error.code === code

/** True when this deployment is opted out, false when its marker is verifiably absent, null when the gate cannot be trusted. */
export async function readHostOptOut(
  profileDirectory: string,
  projectKey: string,
  deploymentId: string
): Promise<boolean | null> {
  let directory
  try {
    directory = await stat(profileDirectory)
  } catch {
    return null
  }
  if (!directory.isDirectory()) {
    return null
  }
  const markerPath = hostOptOutMarkerPath(profileDirectory, projectKey, deploymentId)
  let linkStat
  try {
    linkStat = await lstat(markerPath)
  } catch (error) {
    return errorCode(error, 'ENOENT') ? false : null
  }
  if (linkStat.isSymbolicLink() || !linkStat.isFile()) {
    return null
  }
  let text: string
  try {
    text = await readFile(markerPath, 'utf8')
  } catch {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  const marker = hostOptOutMarkerSchema.safeParse(parsed)
  if (!marker.success) {
    return null
  }
  return marker.data.projectKey === projectKey && marker.data.deploymentId === deploymentId
    ? true
    : null
}

/**
 * Records one opt-out as an immutable marker. True only when a valid marker for exactly
 * this tuple is durably present afterwards: an existing valid marker from an earlier
 * kill counts (first writer wins, unchanged); anything else already at the marker path
 * — a directory, a link, malformed or another tuple's content — is never claimed as
 * persisted, and the store must be repaired by its owner before a kill can land.
 */
export async function writeHostOptOut(
  profileDirectory: string,
  projectKey: string,
  deploymentId: string,
  by: string,
  at: number
): Promise<boolean> {
  const existing = await readHostOptOut(profileDirectory, projectKey, deploymentId)
  if (existing === true) {
    return true
  }
  if (existing === null) {
    return false
  }
  const markerPath = hostOptOutMarkerPath(profileDirectory, projectKey, deploymentId)
  const temporary = join(profileDirectory, `.deployment-opt-out-${randomUUID()}.tmp`)
  const content = `${JSON.stringify({ version: 1, projectKey, deploymentId, by, at })}\n`
  try {
    await writeFile(temporary, content, 'utf8')
    await link(temporary, markerPath)
    return (await readHostOptOut(profileDirectory, projectKey, deploymentId)) === true
  } catch (error) {
    if (errorCode(error, 'EEXIST')) {
      return (await readHostOptOut(profileDirectory, projectKey, deploymentId)) === true
    }
    return false
  } finally {
    await rm(temporary, { force: true }).catch(() => {})
  }
}
