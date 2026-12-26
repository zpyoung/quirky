// The deterministic choice of model for one delegated task: explicit pin first, then the person's
// role preferences, then approved fallbacks, then the lead's own model. A candidate this host cannot
// run, that would break reviewer independence or privacy, or that the shared budget cannot cover is
// skipped with a recorded reason; when nothing permitted fits, the task is deferred to the lead
// instead of silently switching providers. The lead's model is never changed here.

import type { DelegatedTaskKind } from './delegated-task'

export const DELEGATION_ROUTING_ROLES = [
  'planning',
  'implementation',
  'exploration',
  'tests',
  'independent_review',
  'difficult_debugging',
  'summarization'
] as const
export type DelegationRoutingRole = (typeof DELEGATION_ROUTING_ROLES)[number]

export const DELEGATION_TASK_RISKS = ['low', 'medium', 'high'] as const
export type DelegationTaskRisk = (typeof DELEGATION_TASK_RISKS)[number]

export type DelegationModelRef = { agent: string; model: string }

export type DelegationModelCandidate = {
  ref: DelegationModelRef
  /** False when this host proved it cannot run the model now: outage, or no credential for it here. */
  available: boolean
  /** A short code for why not, such as a missing credential on a paired host. Never a secret. */
  problem?: string
  contextWindowTokens: number | null
  /** Only a proven on-this-computer endpoint is local; everything else counts as remote. */
  privacy: 'local' | 'remote' | null
  /** Dollars per million tokens, when a price is known. */
  price: { inputPerMillionUsd: number; outputPerMillionUsd: number } | null
  flat: boolean
}

export type DelegationRoutingPreferences = {
  enabled: boolean
  /** Opt-in: produce shadow retention suggestions. Never changes live model inputs. */
  shadowRetention: boolean
  roles: Partial<Record<DelegationRoutingRole, DelegationModelRef[]>>
  fallback: DelegationModelRef[]
  /** Shared cap for delegated tasks, in millionths of a dollar; null is unmetered. */
  budgetMicros: number | null
}
const MAX_REFS_PER_ROLE = 8
const MAX_FALLBACK_REFS = 8
const MAX_REF_TEXT = 256

export function defaultDelegationRoutingPreferences(): DelegationRoutingPreferences {
  // Off until a person opts in: unconfigured hosts keep the plain pin-or-lead pick, with no
  // catalog probes and no routing text on their delegations.
  return { enabled: false, shadowRetention: false, roles: {}, fallback: [], budgetMicros: null }
}

function modelRefOf(value: unknown): DelegationModelRef | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const { agent, model } = value as { agent?: unknown; model?: unknown }
  if (typeof agent !== 'string' || typeof model !== 'string') {
    return null
  }
  const trimmedAgent = agent.trim()
  const trimmedModel = model.trim()
  if (
    trimmedAgent.length === 0 ||
    trimmedModel.length === 0 ||
    trimmedAgent.length > MAX_REF_TEXT ||
    trimmedModel.length > MAX_REF_TEXT
  ) {
    return null
  }
  return { agent: trimmedAgent, model: trimmedModel }
}

function modelRefsOf(value: unknown, limit: number): DelegationModelRef[] {
  if (!Array.isArray(value)) {
    return []
  }
  const refs: DelegationModelRef[] = []
  for (const entry of value) {
    const ref = modelRefOf(entry)
    if (ref && !refs.some((seen) => sameModelRef(seen, ref))) {
      refs.push(ref)
    }
    if (refs.length >= limit) {
      break
    }
  }
  return refs
}

/** Saved preferences, salvaged: anything unreadable reads as no preference, never as a wider one. */
export function normalizeDelegationRoutingPreferences(raw: unknown): DelegationRoutingPreferences {
  const preferences = defaultDelegationRoutingPreferences()
  if (typeof raw !== 'object' || raw === null) {
    return preferences
  }
  const record = raw as {
    enabled?: unknown
    shadowRetention?: unknown
    roles?: unknown
    fallback?: unknown
    budgetMicros?: unknown
  }
  preferences.enabled = record.enabled === true
  preferences.shadowRetention = record.shadowRetention === true
  if (typeof record.roles === 'object' && record.roles !== null) {
    for (const role of DELEGATION_ROUTING_ROLES) {
      const refs = modelRefsOf(Reflect.get(record.roles, role), MAX_REFS_PER_ROLE)
      if (refs.length > 0) {
        preferences.roles[role] = refs
      }
    }
  }
  preferences.fallback = modelRefsOf(record.fallback, MAX_FALLBACK_REFS)
  preferences.budgetMicros =
    typeof record.budgetMicros === 'number' &&
    Number.isSafeInteger(record.budgetMicros) &&
    record.budgetMicros > 0
      ? record.budgetMicros
      : null
  return preferences
}

/** What one routed task holds back from the shared budget while it runs: its enforced bound.
 *  The ledger reserves the whole task budget for a child, so that bound — never a price
 *  estimate — is what admission may promise. Estimates are for display only. */
export function reservationMicrosFor(
  _expectedCostMicros: number | null,
  taskBudgetMicros: number
): number {
  return taskBudgetMicros
}

/** Shared budget left once unsettled delegations' reservations are held back. */
export function remainingAfterReservations(
  remainingMicros: number | null,
  reservedMicros: number
): number | null {
  return remainingMicros === null ? null : remainingMicros - reservedMicros
}

export function isDefaultDelegationRoutingPreferences(
  preferences: DelegationRoutingPreferences
): boolean {
  return (
    !preferences.enabled &&
    !preferences.shadowRetention &&
    preferences.budgetMicros === null &&
    preferences.fallback.length === 0 &&
    DELEGATION_ROUTING_ROLES.every((role) => !preferences.roles[role]?.length)
  )
}

/** The stored form of the preferences: undefined while they are still the untouched default,
 *  so an opt-in nobody switched on is never copied into settings snapshots or transfer
 *  payloads. Readers normalize undefined back to the default. */
export function sparseDelegationRoutingPreferences(
  raw: unknown
): DelegationRoutingPreferences | undefined {
  const normalized = normalizeDelegationRoutingPreferences(raw)
  return isDefaultDelegationRoutingPreferences(normalized) ? undefined : normalized
}

export function sameModelRef(left: DelegationModelRef, right: DelegationModelRef): boolean {
  return left.agent === right.agent && left.model === right.model
}

/** The role a task routes under: the lead's named role, else the one its kind implies. */
export function roleForDelegatedTask(
  kind: DelegatedTaskKind,
  role?: DelegationRoutingRole
): DelegationRoutingRole {
  if (role !== undefined) {
    return role
  }
  if (kind === 'review') {
    return 'independent_review'
  }
  if (kind === 'edit') {
    return 'implementation'
  }
  return 'exploration'
}

export type DelegationRoutingTask = {
  kind: DelegatedTaskKind
  /** The lead agent's id, so a pin names a full model ref even before the lead's model is known. */
  leadAgent: string
  role?: DelegationRoutingRole
  risk?: DelegationTaskRisk
  /** The model the lead named for this task. A pin is never silently replaced by another model. */
  pinModel?: string | null
  /** The task must not run on a remote endpoint. */
  localOnly?: boolean
  estimatedInputTokens: number
  estimatedOutputTokens: number
  taskBudgetMicros: number
  /** For a review: the model that wrote the edit it assesses, when known. */
  subjectModelRef?: DelegationModelRef | null
  /** A review has a subject edit, so independence must be provable, not assumed. */
  subjectPresent?: boolean
}

export type DelegationRoutingContext = {
  preferences: DelegationRoutingPreferences
  leadRef: DelegationModelRef | null
  /** Models this host may run, approved ones only. A ref not listed here is not permitted. */
  candidates: readonly DelegationModelCandidate[]
  /** Shared budget left across this lead's delegations; null when nobody measured or capped it. */
  budgetRemainingMicros: number | null
  /** False when this host has no model catalog for the lead's agent: routing abstains. */
  catalogKnown: boolean
}

export const ROUTING_REASON_CODES = [
  'routing_disabled',
  'no_catalog',
  'explicit_pin',
  'role_preference',
  'approved_fallback',
  'lead_model',
  'pin_not_approved',
  'pin_unavailable',
  'budget_exhausted',
  'cost_over_shared_budget',
  'cost_over_task_budget',
  'privacy_local_only',
  'insufficient_context',
  'reviewer_is_subject_author',
  'subject_author_unknown',
  'candidate_unavailable',
  'unknown_price',
  'no_permitted_model'
] as const
export type RoutingReasonCode = (typeof ROUTING_REASON_CODES)[number]

export type DelegationRoutingDecision =
  | {
      outcome: 'selected'
      ref: DelegationModelRef
      source: DelegationRoutingSource
      reasons: RoutingReasonCode[]
      fallbackRef: DelegationModelRef | null
      expectedCostMicros: number | null
    }
  | { outcome: 'deferred'; reasons: RoutingReasonCode[]; detail: string }

/** What choosing a model cost, in millionths: a flat model costs nothing extra here. */
export function expectedCostMicros(
  candidate: DelegationModelCandidate,
  task: DelegationRoutingTask
): number | null {
  if (candidate.flat) {
    return 0
  }
  if (candidate.price === null) {
    return null
  }
  return Math.ceil(
    task.estimatedInputTokens * candidate.price.inputPerMillionUsd +
      task.estimatedOutputTokens * candidate.price.outputPerMillionUsd
  )
}

type Permitted = {
  ref: DelegationModelRef
  source: 'pin' | 'role' | 'fallback' | 'lead'
  candidate: DelegationModelCandidate
  costMicros: number | null
  knownContext: boolean
}
const SOURCE_REASONS: Record<Permitted['source'], RoutingReasonCode> = {
  pin: 'explicit_pin',
  role: 'role_preference',
  fallback: 'approved_fallback',
  lead: 'lead_model'
}

/**
 * Chooses the delegate model for one task, or defers it. The order is the person's: pin, role
 * preferences, fallbacks, lead. For high risk, a permitted model whose context and price are known
 * is preferred over one where they are not; the order otherwise stands. Nothing here runs a model.
 */
export function routeDelegationModel(
  task: DelegationRoutingTask,
  context: DelegationRoutingContext
): DelegationRoutingDecision {
  const { preferences, leadRef } = context
  const pinRef: DelegationModelRef | null = task.pinModel
    ? { agent: task.leadAgent, model: task.pinModel }
    : null
  const legacyRef = pinRef ?? leadRef
  if (!preferences.enabled) {
    if (task.localOnly === true) {
      // No probing while off, so no local model can be proven: fail closed.
      return deferred(
        ['privacy_local_only'],
        'this task must not run remotely, and routing is off, so no local model can be proven.'
      )
    }
    return legacyRef
      ? {
          outcome: 'selected',
          ref: legacyRef,
          source: 'disabled',
          reasons: ['routing_disabled'],
          fallbackRef: null,
          expectedCostMicros: null
        }
      : deferred(['routing_disabled'], 'Quirky does not know a model for this task.')
  }
  if (!context.catalogKnown) {
    // Enabled routing with no catalog must not fall through to the legacy pick: that would
    // bypass the budget, privacy and independence gates below. Defer instead.
    return deferred(
      ['no_catalog'],
      'Quirky has no approved-model catalog for this host yet, so no model may be picked.'
    )
  }
  if (context.budgetRemainingMicros !== null && context.budgetRemainingMicros <= 0) {
    return deferred(
      ['budget_exhausted'],
      'the shared delegation budget is exhausted or its spend is unmeasured, so no model may be picked.'
    )
  }
  if (
    context.budgetRemainingMicros !== null &&
    task.taskBudgetMicros > context.budgetRemainingMicros
  ) {
    return deferred(
      ['cost_over_shared_budget'],
      'the enforced task budget exceeds what the shared delegation budget has left.'
    )
  }
  const role = roleForDelegatedTask(task.kind, task.role)
  // Independence follows the work itself, never the named role: a review renamed to another
  // role is still a review of its subject, so a renamed review cannot pass by renaming.
  const isReview = task.kind === 'review'
  if (isReview && task.subjectPresent === true && !task.subjectModelRef) {
    return deferred(
      ['subject_author_unknown'],
      'the author model of the review subject is unknown, so reviewer independence cannot be proven.'
    )
  }
  const ordered: { ref: DelegationModelRef; source: Permitted['source'] }[] = pinRef
    ? [{ ref: pinRef, source: 'pin' }]
    : [
        ...(preferences.roles[role] ?? []).map((ref) => ({
          ref,
          source: 'role' as const
        })),
        ...preferences.fallback.map((ref) => ({ ref, source: 'fallback' as const })),
        ...(leadRef ? [{ ref: leadRef, source: 'lead' as const }] : [])
      ]
  const reasons: RoutingReasonCode[] = []
  const note = (code: RoutingReasonCode): void => {
    if (!reasons.includes(code)) {
      reasons.push(code)
    }
  }
  const permitted: Permitted[] = []
  for (const { ref, source } of ordered) {
    if (permitted.some((seen) => sameModelRef(seen.ref, ref))) {
      continue
    }
    const candidate = context.candidates.find((each) => sameModelRef(each.ref, ref)) ?? null
    if (candidate === null) {
      note(source === 'pin' ? 'pin_not_approved' : 'candidate_unavailable')
      continue
    }
    if (!candidate.available) {
      note(source === 'pin' ? 'pin_unavailable' : 'candidate_unavailable')
      continue
    }
    if (isReview && task.subjectModelRef && sameModelRef(candidate.ref, task.subjectModelRef)) {
      note('reviewer_is_subject_author')
      continue
    }
    if (task.localOnly === true && candidate.privacy !== 'local') {
      note('privacy_local_only')
      continue
    }
    const costMicros = expectedCostMicros(candidate, task)
    if (
      candidate.contextWindowTokens !== null &&
      candidate.contextWindowTokens < task.estimatedInputTokens
    ) {
      note('insufficient_context')
      continue
    }
    permitted.push({
      ref,
      source,
      candidate,
      costMicros,
      knownContext: candidate.contextWindowTokens !== null
    })
  }
  if (permitted.length === 0) {
    return deferred(
      reasons.length > 0 ? reasons : ['no_permitted_model'],
      pinRef
        ? 'the named model is not permitted for this task, and Quirky will not silently pick another.'
        : 'no permitted model fits this task.'
    )
  }
  const ranked =
    task.risk === 'high'
      ? [...permitted].sort((left, right) => rankOf(right) - rankOf(left))
      : permitted
  const [chosen, ...rest] = ranked
  if (chosen === undefined) {
    return deferred(['no_permitted_model'], 'no permitted model fits this task.')
  }
  const chosenReasons: RoutingReasonCode[] = [...reasons, SOURCE_REASONS[chosen.source]]
  if (chosen.costMicros === null && !chosen.candidate.flat) {
    chosenReasons.push('unknown_price')
  }
  return {
    outcome: 'selected',
    ref: chosen.ref,
    source: chosen.source,
    reasons: [...new Set(chosenReasons)],
    fallbackRef: rest[0]?.ref ?? null,
    expectedCostMicros: chosen.costMicros
  }
}

function rankOf(permitted: Permitted): number {
  return (
    (permitted.knownContext ? 2 : 0) +
    (permitted.costMicros !== null || permitted.candidate.flat ? 1 : 0)
  )
}

function deferred(reasons: RoutingReasonCode[], detail: string): DelegationRoutingDecision {
  return { outcome: 'deferred', reasons, detail }
}

/** The anonymized outcome kept with a task: role, reasons and model ids, never prompts or paths. */
export type DelegationRoutingSource = 'pin' | 'role' | 'fallback' | 'lead' | 'disabled' | 'legacy'

export type DelegationRoutingRecord = {
  role: DelegationRoutingRole
  source: DelegationRoutingSource
  reasons: RoutingReasonCode[]
  agent: string
  model: string
  fallbackModel: string | null
  expectedCostMicros: number | null
}

export function routingRecordOf(
  task: DelegationRoutingTask,
  decision: DelegationRoutingDecision
): DelegationRoutingRecord | null {
  if (decision.outcome !== 'selected') {
    return null
  }
  return {
    role: roleForDelegatedTask(task.kind, task.role),
    source: decision.source,
    reasons: decision.reasons,
    agent: decision.ref.agent,
    model: decision.ref.model,
    fallbackModel: decision.fallbackRef?.model ?? null,
    expectedCostMicros: decision.expectedCostMicros
  }
}

const SOURCE_WORDS: Record<DelegationRoutingSource, string> = {
  pin: 'your named model',
  role: 'your role preference',
  fallback: 'an approved fallback',
  lead: "the lead's model",
  disabled: 'routing is off',
  legacy: 'no model catalog here'
}

/** One line for a task's report: chosen model, why, its fallback and what it is expected to cost. */
export function routingSummaryText(record: DelegationRoutingRecord): string {
  const cost =
    record.expectedCostMicros === null
      ? 'cost unknown'
      : `expected $${(record.expectedCostMicros / 1_000_000).toFixed(2)}`
  const fallback =
    record.fallbackModel === null ? 'no fallback' : `fallback ${record.fallbackModel}`
  return `Routed to ${record.model} (${SOURCE_WORDS[record.source]}; ${fallback}; ${cost}).`
}
