import type { SelectionPolicy } from '@quirky/plugin-sdk/objective-comparison'
import { z } from 'zod'
import { canonicalDigest } from '../evidence/canonical-digest'
import {
  decisionReason,
  sha256Schema,
  type Actor,
  type DecisionReason
} from '../evidence/evidence-records'
import type { EvaluationRecords, StateKey } from '../records/evaluation-records'
import {
  buildCohortFrontier,
  extendFrontier,
  intendedCandidate,
  invalidateFrontier,
  isWithdrawnBy,
  type WithdrawableResults
} from './cohort-frontier'
import {
  frontierDigest,
  frontierEntryDigest,
  frontierEntrySchema,
  frontierEventSchema,
  frontierRecordSchema,
  frontierRulesKey,
  intendedCandidateDigest,
  intendedCandidateSchema,
  storedFrontierSchema,
  type FrontierEvent,
  type FrontierRecord,
  type FrontierRules,
  type IntendedCandidate
} from './frontier-records'

const FRONTIER_DOCUMENT = 'frontier'
const ENTRY_DOCUMENT = 'frontier-entry'
const INTENDED_DOCUMENT = 'intended-candidate'
export const FRONTIER = 'frontier'
/** One never-changing state for each withdrawal, because documents can't be listed. */
export const FRONTIER_EVENT = 'frontier-event'

/** Only says which record is the current one. All records stay as documents. */
const frontierStateSchema = z.strictObject({
  version: z.literal(1),
  currentDigest: sha256Schema,
  /** At most one named candidate for each record, by the record's digest. */
  intended: z.record(sha256Schema, sha256Schema)
})

type FrontierState = z.infer<typeof frontierStateSchema>
type Current = { state: FrontierState; revision: number; record: FrontierRecord }
type Refusal = { ok: false; reasons: DecisionReason[] }

const refuse = (code: string, subject: string): Refusal => ({
  ok: false,
  reasons: [decisionReason(code, subject)]
})

/** Null when missing. One that no longer matches its digest, or lacks a result, is never shown. */
export function readFrontier(
  records: EvaluationRecords,
  projectKey: string,
  digest: string
): FrontierRecord | null {
  const document = records.document(projectKey, FRONTIER_DOCUMENT, digest)
  if (document === null) {
    return null
  }
  const stored = storedFrontierSchema.safeParse(document)
  const entries = z
    .array(frontierEntrySchema)
    .safeParse(
      stored.data?.entries.map((entry) => records.document(projectKey, ENTRY_DOCUMENT, entry))
    )
  const record: FrontierRecord | null =
    stored.success && entries.success ? { ...stored.data, entries: entries.data } : null
  if (record === null || frontierDigest(record) !== digest) {
    throw new Error('frontier_changed_in_store')
  }
  return record
}

function currentFrontier(records: EvaluationRecords, key: StateKey): Current | null {
  const stored = records.state(key)
  if (stored === null) {
    return null
  }
  const state = frontierStateSchema.parse(stored.state)
  const record = readFrontier(records, key.projectKey, state.currentDigest)
  if (record === null) {
    throw new Error('frontier_missing')
  }
  return { state, revision: stored.revision, record }
}

/** A stored one that no longer matches its digest, or lacks a part. */
export function isDamaged(error: unknown): boolean {
  return (
    error instanceof Error &&
    ['frontier_changed_in_store', 'frontier_missing'].includes(error.message)
  )
}

/** For work that has to go on without the damaged one, such as a verdict or erasing a case. */
function currentOrDamaged(records: EvaluationRecords, key: StateKey): Current | null | 'damaged' {
  try {
    return currentFrontier(records, key)
  } catch (error) {
    if (isDamaged(error)) {
      return 'damaged'
    }
    throw error
  }
}

/** Equal rules and an equal baseline always lead to the same one. */
export function frontierKey(
  projectKey: string,
  rules: FrontierRules,
  baselineDigest: string
): StateKey {
  const identity = canonicalDigest('frontier', [frontierRulesKey(rules), baselineDigest])
  return { projectKey, kind: FRONTIER, stateId: `frontier_${identity.slice(0, 40)}` }
}

function putFrontier(
  records: EvaluationRecords,
  projectKey: string,
  record: FrontierRecord,
  previous: FrontierRecord | null,
  now: number
): string {
  const stored = new Set(previous?.entries)
  const digest = frontierDigest(record)
  const entries = record.entries.map((entry) => {
    const entryDigest = frontierEntryDigest(entry)
    if (!stored.has(entry)) {
      records.putDocument(projectKey, ENTRY_DOCUMENT, entryDigest, entry, now)
    }
    return entryDigest
  })
  records.putDocument(projectKey, FRONTIER_DOCUMENT, digest, { ...record, entries }, now)
  return digest
}

/** Stores the new record next to the old one. False when nothing changed. */
function replaceFrontier(
  records: EvaluationRecords,
  key: StateKey,
  { state, revision, record }: Current,
  next: FrontierRecord,
  now: number
): boolean {
  if (next === record) {
    return false
  }
  const currentDigest = putFrontier(records, key.projectKey, next, record, now)
  records.saveState(key, revision, { state: { ...state, currentDigest }, isOpen: true, at: now })
  return true
}

function knownEvents(records: EvaluationRecords, projectKey: string): FrontierEvent[] {
  return records
    .openStates(projectKey, FRONTIER_EVENT)
    .map((key) => frontierEventSchema.parse(records.state(key)?.state))
}

/** Why these results stopped counting in every comparison of the project, or null. */
export function knownWithdrawal(
  records: EvaluationRecords,
  projectKey: string,
  results: WithdrawableResults
): FrontierEvent['kind'] | null {
  return (
    knownEvents(records, projectKey).find((event) => isWithdrawnBy(results, event))?.kind ?? null
  )
}

/** Setups that somebody withdrew, also those that no stored comparison shows. */
export function withdrawnConfigurations(records: EvaluationRecords, projectKey: string): string[] {
  return knownEvents(records, projectKey).flatMap(({ kind, subject }) =>
    kind === 'candidate-withdrawn' ? [subject] : []
  )
}

/**
 * One frontier for each set of rules and baseline. Results that come later make a new record, and
 * a repeat of known ones changes nothing.
 */
export function publishFrontier(
  records: EvaluationRecords,
  projectKey: string,
  input: { rules: unknown; entries: readonly unknown[]; baselineDigest: string },
  now: number
): { ok: true; key: StateKey; digest: string } | Refusal {
  return records.transaction(() => {
    const events = knownEvents(records, projectKey)
    const built = buildCohortFrontier({ ...input, events, builtAt: now })
    if (!built.ok) {
      return built
    }
    const { frontier } = built
    if (!frontierRecordSchema.safeParse(frontier).success) {
      return refuse('frontier_malformed', frontier.rules.id)
    }
    const { rules, baselineDigest, entries } = frontier
    const key = frontierKey(projectKey, rules, baselineDigest)
    const current = currentOrDamaged(records, key)
    if (current === 'damaged') {
      return refuse('frontier_changed_in_store', key.stateId)
    }
    if (current === null) {
      const digest = putFrontier(records, projectKey, frontier, null, now)
      const state: FrontierState = { version: 1, currentDigest: digest, intended: {} }
      records.openState(key, { documentDigest: null, state, at: now })
      return { ok: true, key, digest }
    }
    const next = extendFrontier(current.record, { entries, fixedAt: rules.fixedAt }, events, now)
    replaceFrontier(records, key, current, next, now)
    return { ok: true, key, digest: frontierDigest(next) }
  })
}

/**
 * Applies one event to every frontier of the project together, and keeps it for those built or
 * extended later. Returns the ones it changed.
 */
export function invalidateFrontiers(
  records: EvaluationRecords,
  projectKey: string,
  event: FrontierEvent
): StateKey[] {
  // an unreadable one would end every later publish
  const { kind, subject, at } = frontierEventSchema.parse(event)
  const identity = canonicalDigest(FRONTIER_EVENT, [kind, subject]).slice(0, 40)
  return records.transaction(() => {
    records.openState(
      { projectKey, kind: FRONTIER_EVENT, stateId: `event_${identity}` },
      { documentDigest: null, state: event, at }
    )
    return records.openStates(projectKey, FRONTIER).filter((key) => {
      const current = currentOrDamaged(records, key)
      return (
        current !== null &&
        current !== 'damaged' &&
        replaceFrontier(records, key, current, invalidateFrontier(current.record, event), at)
      )
    })
  })
}

function intendedFor(
  records: EvaluationRecords,
  { projectKey }: StateKey,
  { currentDigest, intended }: FrontierState
): IntendedCandidate | null {
  const document = Object.hasOwn(intended, currentDigest)
    ? records.document(projectKey, INTENDED_DOCUMENT, intended[currentDigest])
    : null
  return intendedCandidateSchema.nullable().parse(document)
}

export type LoadedFrontier = {
  digest: string
  record: FrontierRecord
  intended: IntendedCandidate | null
  /** Somebody named a candidate, and then other results came in. It has to be named again. */
  isChoiceOutdated: boolean
}

export function loadFrontier(records: EvaluationRecords, key: StateKey): LoadedFrontier | null {
  const current = currentFrontier(records, key)
  if (current === null) {
    return null
  }
  const { state, record } = current
  const intended = intendedFor(records, key, state)
  return {
    digest: state.currentDigest,
    record,
    intended,
    isChoiceOutdated: intended === null && Object.keys(state.intended).length > 0
  }
}

/**
 * Names one candidate for the record that the caller saw. It approves nothing: final qualification
 * and a person's approval still have to follow.
 */
export function freezeIntendedCandidate(
  records: EvaluationRecords,
  key: StateKey,
  { digest, choice, namedBy }: { digest: string; choice: SelectionPolicy; namedBy: Actor },
  now: number
): { ok: true; intended: IntendedCandidate } | Refusal {
  return records.transaction(() => {
    const current = currentFrontier(records, key)
    if (current === null) {
      return refuse('frontier_unknown', key.stateId)
    }
    const { state, revision, record } = current
    if (state.currentDigest !== digest) {
      return refuse('frontier_replaced', state.currentDigest)
    }
    const earlier = intendedFor(records, key, state)
    const named = intendedCandidate(record, choice, { namedBy, frozenAt: now })
    if (!named.ok) {
      return named
    }
    const intendedDigest = intendedCandidateDigest(named.intended)
    if (earlier !== null) {
      return earlier.configurationDigest === named.intended.configurationDigest
        ? { ok: true, intended: earlier }
        : refuse('intended_already_frozen', earlier.configurationDigest)
    }
    records.putDocument(key.projectKey, INTENDED_DOCUMENT, intendedDigest, named.intended, now)
    records.saveState(key, revision, {
      state: { ...state, intended: { ...state.intended, [digest]: intendedDigest } },
      isOpen: true,
      at: now
    })
    return named
  })
}
