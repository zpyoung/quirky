import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  actorSchema,
  decisionReason,
  epochMsSchema,
  sha256Schema,
  tokenSchema,
  type Actor,
  type DecisionReason
} from '../evidence/evidence-records'
import { canonicalDigest } from '../evidence/canonical-digest'
import type { StateKey } from '../records/evaluation-records'
import type { RecordedStore } from './attempt-recording'
import { trialOperationId } from './trial-budget'
import {
  TRIAL_CONTRACTS,
  trialGuaranteeProblems,
  type TrialAccessSupport
} from './measured-guarantees'
import type { TrialSend } from './trial-ports'

/** The measured-mode binding of one experiment, under the experiment's own ID. */
export const MEASURED_RUN = 'measured-run'
/** One measured trial's workspace and session, keyed by its dataset workspace ID. */
export const MEASURED_TRIAL = 'measured-trial'

/** The smallest active time a host chat limit accepts (`sessionLimitsSchema`). */
export const LEAST_ACTIVE_MS = 10_000

/** How long an approval lasts when the plan itself has no deadline. */
export const MEASURED_APPROVAL_MS = 30 * 86_400_000

const agentName = z.string().min(1).max(64)

/**
 * An owner approval to run one approved plan with agents instead of a person. It binds the plan
 * digest, the provider, the exact dataset scope, the per-trial spend and timeout, and the host
 * capability versions and guarantees probed when it was given. Nothing dispatches without it, and
 * a resumed run re-verifies it before every start.
 */
export const measuredBindingSchema = z.strictObject({
  version: z.literal(1),
  planDigest: sha256Schema,
  datasetExperimentId: tokenSchema,
  agent: agentName,
  model: z.string().min(1).max(128).nullable(),
  effort: z.string().min(1).max(64).nullable(),
  costMicros: z.number().int().positive(),
  activeMs: z.number().int().positive(),
  contracts: z.record(tokenSchema, z.number().int().positive()),
  support: z.strictObject({
    isolated: z.literal(true),
    workspaceWrites: z.literal('confined'),
    filesOutsideWorkspace: z.literal('denied'),
    hardCostCap: z.boolean()
  }),
  by: actorSchema,
  at: epochMsSchema,
  /** No trial starts after this. A resumed run re-verifies it at dispatch, not only at approval. */
  expiresAt: epochMsSchema,
  /** `disabling` drains in-flight trials before the binding goes away and the recorded lane resumes. */
  state: z.enum(['enabled', 'disabling']),
  disabledAt: epochMsSchema.nullable()
})

export type MeasuredBinding = z.infer<typeof measuredBindingSchema>

/** What one trial's agent was given, and what came of it. The workspace ID is the state ID. */
export const measuredTrialSchema = z.strictObject({
  version: z.literal(1),
  experimentId: tokenSchema,
  sendOperationId: tokenSchema,
  trialOperationId: tokenSchema,
  ordinal: z.number().int().nonnegative(),
  caseId: tokenSchema,
  armId: tokenSchema,
  repeat: z.number().int().positive(),
  workspaceId: tokenSchema,
  /** Digest of the immutable binding fields this trial was launched under. */
  bindingDigest: sha256Schema,
  hostWorkspaceId: z.string().min(1).max(256).nullable(),
  sessionId: z.string().min(1).max(256).nullable(),
  model: z.string().min(1).max(128).nullable(),
  phase: z.enum(['opening', 'running', 'sealed', 'spoiled', 'failed']),
  /** Why a sealed trial cannot count, or why it failed. Null while it may still count. */
  problem: tokenSchema.nullable(),
  spendMicros: z.number().int().nonnegative().nullable(),
  durationMs: z.number().int().nonnegative().nullable(),
  inputDigest: sha256Schema.nullable(),
  at: epochMsSchema
})

export type MeasuredTrial = z.infer<typeof measuredTrialSchema>

export type MeasuredProbe = {
  contracts: Readonly<Record<string, number>>
  support: TrialAccessSupport
}

/** A fresh dataset workspace ID for one measured trial. */
export const newMeasuredWorkspaceId = (): string => `workspace-${randomUUID()}`

const bindingKey = (
  { projectKey }: Pick<RecordedStore, 'projectKey'>,
  experimentId: string
): StateKey => ({
  projectKey,
  kind: MEASURED_RUN,
  stateId: experimentId
})

export const trialKey = (
  { projectKey }: Pick<RecordedStore, 'projectKey'>,
  workspaceId: string
): StateKey => ({
  projectKey,
  kind: MEASURED_TRIAL,
  stateId: workspaceId
})

export function loadMeasuredBinding(
  store: Pick<RecordedStore, 'records' | 'projectKey'>,
  experimentId: string
): MeasuredBinding | null {
  const stored = store.records.state(bindingKey(store, experimentId))
  return stored ? measuredBindingSchema.parse(stored.state) : null
}

/** Replaces any earlier binding. Call it in a transaction. */
export function saveMeasuredBinding(
  store: Pick<RecordedStore, 'records' | 'projectKey'>,
  experimentId: string,
  binding: MeasuredBinding
): void {
  const key = bindingKey(store, experimentId)
  const stored = store.records.state(key)
  if (stored) {
    store.records.saveState(key, stored.revision, { state: binding, isOpen: true, at: binding.at })
  } else {
    store.records.openState(key, { documentDigest: null, state: binding, at: binding.at })
  }
}

/** Digest of the fields approval binds and re-approval cannot quietly change under a trial. */
export function bindingDigestOf(binding: MeasuredBinding): string {
  const { state: _state, disabledAt: _disabledAt, ...immutable } = binding
  return canonicalDigest('measured-binding', immutable)
}

/** Marks the binding disabling: no new dispatch, in-flight trials drain, then it is removed. */
export function disableMeasuredBinding(
  store: RecordedStore,
  experimentId: string,
  now: number
): void {
  store.records.transaction(() => {
    const binding = loadMeasuredBinding(store, experimentId)
    if (binding?.state === 'enabled') {
      saveMeasuredBinding(store, experimentId, {
        ...binding,
        state: 'disabling',
        disabledAt: now
      })
    }
  })
}

/** Takes the binding back, so the recorded lane drives the experiment again. */
export function removeMeasuredBinding(store: RecordedStore, experimentId: string): void {
  store.records.transaction(() => {
    const key = bindingKey(store, experimentId)
    if (store.records.state(key)) {
      store.records.removeState(key)
    }
  })
}

export function loadMeasuredTrial(store: RecordedStore, workspaceId: string): MeasuredTrial | null {
  const stored = store.records.state(trialKey(store, workspaceId))
  return stored ? measuredTrialSchema.parse(stored.state) : null
}

/** Saves one trial row, opening it on first save and closing it when `isOpen` is false. */
export function saveMeasuredTrial(
  store: Pick<RecordedStore, 'records' | 'projectKey'>,
  row: MeasuredTrial,
  isOpen: boolean
): void {
  const key = trialKey(store, row.workspaceId)
  const stored = store.records.state(key)
  if (stored) {
    store.records.saveState(key, stored.revision, { state: row, isOpen, at: row.at })
  } else if (isOpen) {
    store.records.openState(key, { documentDigest: null, state: row, at: row.at })
  }
}

function allMeasuredTrials(store: Pick<RecordedStore, 'records' | 'projectKey'>): MeasuredTrial[] {
  const { projectKey } = store
  const keys = [
    ...store.records.openStates(projectKey, MEASURED_TRIAL),
    ...store.records.closedStates(projectKey, MEASURED_TRIAL)
  ]
  return keys.flatMap((key) => {
    const stored = store.records.state(key)
    return stored ? [measuredTrialSchema.parse(stored.state)] : []
  })
}

/** The row a dispatched send registered before its session started, if it still has one. */
export function measuredTrialBySend(
  store: RecordedStore,
  sendOperationId: string
): MeasuredTrial | null {
  const rows = allMeasuredTrials(store).filter((row) => row.sendOperationId === sendOperationId)
  return rows.find((row) => row.phase === 'opening' || row.phase === 'running') ?? rows[0] ?? null
}

/**
 * Session IDs of this experiment's trials sealed problem-free under this binding, read from
 * durable trial rows. This durable set is the authoritative input for session binding: a
 * claimed session qualifies only by membership here, never by its own fields alone.
 */
export function sealedTrialSessions(
  store: Pick<RecordedStore, 'records' | 'projectKey'>,
  binding: MeasuredBinding,
  experimentId: string
): string[] {
  const digest = bindingDigestOf(binding)
  return allMeasuredTrials(store).flatMap((row) =>
    row.experimentId === experimentId &&
    row.bindingDigest === digest &&
    row.phase === 'sealed' &&
    row.problem === null &&
    row.sessionId !== null
      ? [row.sessionId]
      : []
  )
}

/** The row of the session `sessions.receipt` or a launch reply named. */
export function measuredTrialBySession(
  store: Pick<RecordedStore, 'records' | 'projectKey'>,
  sessionId: string
): MeasuredTrial | null {
  return allMeasuredTrials(store).find((row) => row.sessionId === sessionId) ?? null
}

/**
 * Whether this exact send was sealed under this binding: its own row, with this binding's
 * digest, a session, and no problem. A seal from an earlier send of the same trial never
 * proves a later attempt, and anything else — recorded by hand, spoiled, or under another
 * binding — never proves a trial was launched.
 */
export function trialWasLaunched(
  store: RecordedStore,
  binding: MeasuredBinding,
  trialOperationIdValue: string,
  attempt: number
): boolean {
  const row = measuredTrialBySend(
    store,
    `evaluations:${trialOperationId(trialOperationIdValue, attempt)}`
  )
  return (
    row !== null &&
    row.bindingDigest === bindingDigestOf(binding) &&
    row.phase === 'sealed' &&
    row.problem === null &&
    row.sessionId !== null
  )
}

/** Trials of one experiment whose row is still open (opening or running). */
export function openMeasuredTrials(store: RecordedStore, experimentId: string): MeasuredTrial[] {
  return allMeasuredTrials(store).filter(
    (row) =>
      row.experimentId === experimentId &&
      row.phase !== 'sealed' &&
      row.phase !== 'spoiled' &&
      row.phase !== 'failed'
  )
}

/**
 * Why this binding may not dispatch `send` under the host as probed now. Empty means it may: the
 * plan, spend and timeout are the approved ones, the contracts are the approved versions, and
 * every guarantee the approval relied on still holds.
 */
export function bindingProblems(
  binding: MeasuredBinding,
  probe: MeasuredProbe,
  send: Pick<TrialSend, 'planDigest' | 'limits'>,
  now: number = Date.now()
): DecisionReason[] {
  const problems: DecisionReason[] = []
  if (now > binding.expiresAt) {
    problems.push(decisionReason('measured_approval_expired', 'expiresAt'))
  }
  if (binding.planDigest !== send.planDigest) {
    problems.push(decisionReason('measured_plan_changed', binding.planDigest))
  }
  if (binding.costMicros !== send.limits.costMicros) {
    problems.push(decisionReason('measured_spend_changed', 'costMicros'))
  }
  if (binding.activeMs !== send.limits.activeMs) {
    problems.push(decisionReason('measured_timeout_changed', 'activeMs'))
  }
  if (binding.activeMs < LEAST_ACTIVE_MS) {
    problems.push(decisionReason('measured_time_unsupported', 'activeMs'))
  }
  problems.push(...trialGuaranteeProblems(probe.contracts, probe.support))
  for (const [name, version] of Object.entries(binding.contracts)) {
    if (probe.contracts[name] !== version) {
      problems.push(decisionReason('measured_contract_changed', name))
    }
  }
  if (probe.support.hardCostCap !== binding.support.hardCostCap) {
    problems.push(decisionReason('measured_capability_changed', 'hardCostCap'))
  }
  return problems
}

/** The binding an approval would write for `planDigest` and limits, once the probe qualifies. */
export function measuredBindingOf(input: {
  planDigest: string
  datasetExperimentId: string
  agent: string
  model: string | null
  effort: string | null
  costMicros: number
  activeMs: number
  probe: MeasuredProbe
  by: Actor
  at: number
  expiresAt: number
}): MeasuredBinding {
  const { probe } = input
  return {
    version: 1,
    planDigest: input.planDigest,
    datasetExperimentId: input.datasetExperimentId,
    agent: input.agent,
    model: input.model,
    effort: input.effort,
    costMicros: input.costMicros,
    activeMs: input.activeMs,
    contracts: Object.fromEntries(
      TRIAL_CONTRACTS.map((name) => [name, probe.contracts[name] ?? 0]).filter(
        ([, version]) => version === 1
      )
    ),
    support: {
      isolated: true,
      workspaceWrites: 'confined',
      filesOutsideWorkspace: 'denied',
      hardCostCap: probe.support.hardCostCap === true
    },
    by: input.by,
    at: input.at,
    expiresAt: input.expiresAt,
    state: 'enabled',
    disabledAt: null
  }
}
