import { z } from 'zod'
import { parseHoldKey } from '../../../shared/avatar/avatar-hold-keys'
import type { BlockedOperation } from '../../../shared/fork-heimdall/blocked-operation'
import {
  getCurrentEscalationOccurrence,
  getLatestEscalations
} from '../../../shared/fork-heimdall/ledger-queries'
import type {
  EscalationEntry,
  LedgerEntry,
  WatcherLedger
} from '../../../shared/fork-heimdall/ledger-types'
import {
  DeviationSchema,
  ownerDeviationEscalationId,
  type Deviation
} from '../../../shared/fork-heimdall/owner/deviation'
import {
  hasAvatarItemOlderThan,
  hasAvatarItemWithoutOptions,
  offerToAvatar,
  resolveAvatarItem,
  resolveAvatarItemOlderThan,
  resolveAvatarItemsWhere
} from '../../avatar/avatar-offer'
import { heimdallEscalationOfferInput, watcherHoldKey } from '../../avatar/avatar-offer-inputs'
import { getQuestionEscalationsToResolve } from '../question-resolution'
import type { RunnerLedgerStore } from '../runner-state'

export { ownerDeviationEscalationId }

export const OWNER_DEVIATION_ESCALATION_KIND = 'owner-deviation'

export type OwnerDeviationEscalation = EscalationEntry & { escalationKind: 'owner-deviation' }

export function isOwnerDeviationEscalation(
  entry: EscalationEntry
): entry is OwnerDeviationEscalation {
  return entry.escalationKind === 'owner-deviation'
}

export function ownerDeviationWakeToken(entry: OwnerDeviationEscalation): string {
  const wakeId = decodeReason(entry.reason)?.wakeId
  return wakeId
    ? `${entry.escalationId}:${entry.foldCount}:${wakeId}`
    : `${entry.escalationId}:${entry.foldCount}`
}

export function ownerInterventionSubmissionSubject(
  watcherId: string,
  entry: OwnerDeviationEscalation
): string {
  return `heimdall-owner-intervention:${watcherId}:${ownerDeviationWakeToken(entry)}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** When the owner's ready submission for this wake was first accepted, or null if it hasn't been. */
export function ownerInterventionAcceptedAtMs(
  ledger: WatcherLedger,
  watcherId: string,
  pending: OwnerDeviationEscalation
): number | null {
  const subject = ownerInterventionSubmissionSubject(watcherId, pending)
  const accepted = ledger.entries.find((entry) => {
    if (entry.kind !== 'evidence' || entry.evidenceKind !== 'orchestration-mailbox') {
      return false
    }
    const fact = entry.payload
    return (
      isRecord(fact) && fact.type === 'status' && fact.subject === subject && fact.body === 'ready'
    )
  })
  return accepted?.atMs ?? null
}

// `EscalationEntry.reason` is a free-form string; encoding the deviation into it round-trips the
// structured value through the same durable, dedupe-by-id mechanism a worker escalation already
// uses, without a new ledger entry kind. Later keys are optional because legacy records omit them
// and older readers ignore them.
const ReasonExtrasSchema = z.object({
  occurrence: z.string().min(1).optional(),
  // Written with the transfer itself, so a restart knows what is still owed to the human.
  handoff: z.object({ operationId: z.string().min(1), parks: z.boolean() }).optional(),
  answer: z.object({ operationId: z.string().min(1) }).optional()
})
type EncodedReason = {
  summary: string
  note: string
  deviation: Deviation
  wakeId?: string
} & z.infer<typeof ReasonExtrasSchema>

function encodeReason(record: Omit<EncodedReason, 'summary'>): string {
  const { deviation, note, wakeId, occurrence, handoff, answer } = record
  const summary = deviation.detail ? `${deviation.kind}: ${deviation.detail}` : deviation.kind
  return JSON.stringify({
    summary,
    note,
    deviation,
    ...(wakeId === undefined ? {} : { wakeId }),
    ...(occurrence === undefined ? {} : { occurrence }),
    ...(handoff === undefined ? {} : { handoff }),
    ...(answer === undefined ? {} : { answer })
  } satisfies EncodedReason)
}

export function decodeReason(reason: string | undefined): EncodedReason | null {
  if (!reason) {
    return null
  }
  try {
    const raw: unknown = JSON.parse(reason)
    if (
      typeof raw !== 'object' ||
      raw === null ||
      !('summary' in raw) ||
      typeof raw.summary !== 'string' ||
      !('note' in raw) ||
      typeof raw.note !== 'string' ||
      ('wakeId' in raw &&
        raw.wakeId !== undefined &&
        (typeof raw.wakeId !== 'string' || raw.wakeId.length === 0)) ||
      !('deviation' in raw)
    ) {
      return null
    }
    const deviation = DeviationSchema.safeParse(raw.deviation)
    const wakeId = 'wakeId' in raw && typeof raw.wakeId === 'string' ? raw.wakeId : undefined
    const extras = ReasonExtrasSchema.safeParse(raw)
    return deviation.success
      ? {
          ...(extras.success ? extras.data : {}),
          summary: raw.summary,
          note: raw.note,
          deviation: deviation.data,
          ...(wakeId === undefined ? {} : { wakeId })
        }
      : null
  } catch {
    return null
  }
}

/** Stable across the re-wakes and answers of one occurrence; a recurrence gets a new one. */
export function ownerOccurrenceId(ledger: WatcherLedger, entry: EscalationEntry): string {
  const decoded = decodeReason(entry.reason)
  return (
    decoded?.occurrence ??
    decoded?.wakeId ??
    getCurrentEscalationOccurrence(ledger, entry.escalationId)[0]?.eventId ??
    entry.eventId
  )
}

/**
 * The reason for reopening an answered escalation. It carries a new wake nonce so the earlier
 * turn's accepted submission and report path cannot authorize the next one.
 */
export function answeredOwnerReason(
  ledger: WatcherLedger,
  entry: EscalationEntry,
  wakeId: string,
  operationId: string | null
): string | undefined {
  const decoded = decodeReason(entry.reason)
  return decoded
    ? encodeReason({
        deviation: decoded.deviation,
        note: 'operator-answered',
        wakeId,
        occurrence: ownerOccurrenceId(ledger, entry),
        ...(operationId === null ? {} : { answer: { operationId } })
      })
    : entry.reason
}

/** The structured deviation an owner-deviation escalation was recorded for, if it decodes cleanly. */
export function decodeOwnerDeviation(entry: OwnerDeviationEscalation): Deviation | null {
  return decodeReason(entry.reason)?.deviation ?? null
}

/** A short human-readable line for status/debug surfaces; falls back to the raw reason if undecodable. */
export function describeOwnerDeviationEscalation(entry: OwnerDeviationEscalation): string {
  const decoded = decodeReason(entry.reason)
  return decoded ? `${decoded.summary} (${decoded.note})` : (entry.reason ?? entry.escalationId)
}

/** The current owner-deviation escalation for `deviation`, if this watcher has recorded one. */
export function findOwnerDeviationEscalation(
  ledger: WatcherLedger,
  watcherId: string,
  deviation: Deviation
): OwnerDeviationEscalation | null {
  const escalationId = ownerDeviationEscalationId(watcherId, deviation)
  const entry = getLatestEscalations(ledger).find(
    (candidate) => candidate.escalationId === escalationId
  )
  return entry && isOwnerDeviationEscalation(entry) ? entry : null
}

/** The oldest still-open owner-deviation escalation, since the owner processes one turn at a time. */
export function findOldestOpenOwnerDeviation(
  ledger: WatcherLedger
): OwnerDeviationEscalation | null {
  const open = getLatestEscalations(ledger).filter(
    (entry): entry is OwnerDeviationEscalation =>
      entry.escalationKind === 'owner-deviation' && entry.status === 'open'
  )
  return open.length === 0
    ? null
    : open.reduce((oldest, candidate) => (candidate.atMs < oldest.atMs ? candidate : oldest))
}

export type DeviationRecordDependencies = {
  ledgerStore: Pick<RunnerLedgerStore, 'append' | 'read'>
  now(): number
  createId(): string
}

/** Older releases left an escalated row in place on disarm; it no longer waits for anyone. */
export function isStillEscalated(ledger: WatcherLedger, entry: EscalationEntry): boolean {
  return (
    entry.status === 'escalated' &&
    !ledger.entries
      .slice(ledger.entries.findIndex((candidate) => candidate.eventId === entry.eventId) + 1)
      .some(
        (candidate) =>
          candidate.kind === 'escalation' && candidate.escalationKind === 'control-disarm'
      )
  )
}

/**
 * Records `deviation` as an open escalation, deduping a repeat observation on a later tick the same
 * way a worker escalation dedupes. Returns the entry whether it was newly appended or already open.
 *
 * `foldCount` restarts at 1 for a fresh occurrence rather than carrying forward a prior, now-dead
 * lifecycle's count — matching `park()`'s own convention, and required so a deviation that recurs
 * after resolving gets its own full retry-once budget rather than inheriting exhaustion from the
 * earlier occurrence's history.
 */
export function recordDeviation(
  dependencies: DeviationRecordDependencies,
  watcherId: string,
  deviation: Deviation
): OwnerDeviationEscalation {
  const ledger = dependencies.ledgerStore.read(watcherId)
  const existing = findOwnerDeviationEscalation(ledger, watcherId, deviation)
  if (existing?.status === 'open' || (existing && isStillEscalated(ledger, existing))) {
    return existing
  }
  const eventId = dependencies.createId()
  const entry: OwnerDeviationEscalation = {
    eventId,
    watcherId,
    atMs: dependencies.now(),
    origin: 'owner',
    class: 'fact',
    kind: 'escalation',
    escalationId: ownerDeviationEscalationId(watcherId, deviation),
    escalationKind: 'owner-deviation',
    status: 'open',
    foldCount: 1,
    reason: encodeReason({ deviation, note: 'recorded', wakeId: eventId })
  }
  dependencies.ledgerStore.append(watcherId, entry)
  return entry
}

/**
 * Marks the current turn as sent without spending a retry — `recordDeviation`/`reRaiseDeviation`
 * open a turn (bump `foldCount`); this only flips its note once the brief has actually gone out, so
 * a crash between recording and sending resumes as "not yet sent" rather than skipping the send.
 */
export function markOwnerTurnSent(
  dependencies: DeviationRecordDependencies,
  watcherId: string,
  current: OwnerDeviationEscalation
): OwnerDeviationEscalation {
  const decoded = decodeReason(current.reason)
  if (!decoded) {
    throw new Error(`Owner deviation escalation ${current.escalationId} does not decode`)
  }
  const entry: OwnerDeviationEscalation = {
    ...current,
    eventId: dependencies.createId(),
    atMs: dependencies.now(),
    reason: encodeReason({ ...decoded, note: 'waiting-for-reply' })
  }
  dependencies.ledgerStore.append(watcherId, entry)
  return entry
}

export function ownerTurnAwaitingSend(entry: OwnerDeviationEscalation): boolean {
  return decodeReason(entry.reason)?.note !== 'waiting-for-reply'
}

/** Re-raises or re-wakes for the same deviation, bumping the retry-once counter with a fresh note. */
export function reRaiseDeviation(
  dependencies: DeviationRecordDependencies,
  watcherId: string,
  current: OwnerDeviationEscalation,
  note: string
): OwnerDeviationEscalation {
  const decoded = decodeReason(current.reason)
  if (!decoded) {
    throw new Error(`Owner deviation escalation ${current.escalationId} does not decode`)
  }
  const entry: OwnerDeviationEscalation = {
    ...current,
    eventId: dependencies.createId(),
    atMs: dependencies.now(),
    status: 'open',
    foldCount: current.foldCount + 1,
    reason: encodeReason({ ...decoded, note })
  }
  dependencies.ledgerStore.append(watcherId, entry)
  return entry
}

export const OWNER_HANDOFF_NOTIFIED_EVIDENCE_KIND = 'owner-handoff-notified'

/**
 * Offers `entry` for your attention. An open item recorded before `sinceMs` belongs to an earlier
 * wait and is replaced, so this one is announced; a repeat of the same offer adds nothing. An
 * escalation that parks nothing takes no answer, only Dismiss.
 */
function offerOwnerEscalation(
  ledger: WatcherLedger,
  entry: OwnerDeviationEscalation,
  sinceMs: number,
  takesAnswer: boolean = decodeReason(entry.reason)?.handoff?.parks !== false
): void {
  const { watcherId } = ledger
  const decoded = decodeReason(entry.reason)
  const deviation = decoded?.deviation
  const input = heimdallEscalationOfferInput(
    { watcherId, entryId: entry.escalationId, repoId: null, worktreeId: null },
    decoded?.note ?? entry.reason ?? entry.escalationId,
    {
      takesAnswer,
      workerAwaitsReply:
        deviation?.kind === 'worker-question' &&
        getQuestionEscalationsToResolve(ledger, watcherId, deviation.messageId).some(
          (transition) => transition.status === 'resolved'
        )
    }
  )
  resolveAvatarItemOlderThan(input.holdKey, sinceMs)
  offerToAvatar(input)
}

/** Ends this watcher's open escalation items, all of them or those `ends` picks. */
export function endOwnerEscalationItems(
  watcherId: string,
  ends: (escalationId: string) => boolean = () => true
): void {
  resolveAvatarItemsWhere((holdKey, kind) => {
    const key = parseHoldKey(holdKey)
    return (
      kind === 'heimdall-escalation' &&
      key?.kind === 'heimdall' &&
      key.watcherId === watcherId &&
      ends(key.entryId)
    )
  })
}

/** Unparked escalations about a dispatch that has ended since they were raised. */
export function escalationsOutlivedByDispatch(ledger: WatcherLedger): ReadonlySet<string> {
  const outlived = new Set<string>()
  for (const entry of getLatestEscalations(ledger)) {
    const decoded = decodeReason(entry.reason)
    const deviation = decoded?.deviation
    if (
      entry.status !== 'escalated' ||
      decoded?.handoff?.parks !== false ||
      !deviation ||
      !('dispatchId' in deviation) ||
      !deviation.dispatchId
    ) {
      continue
    }
    const attemptIds = new Set<string>()
    for (const each of ledger.entries) {
      if (each.kind === 'attempt' && each.dispatchId === deviation.dispatchId) {
        attemptIds.add(each.attemptId)
      }
    }
    const raisedAt = ledger.entries.findIndex((each) => each.eventId === entry.eventId)
    if (
      ledger.entries
        .slice(raisedAt + 1)
        .some((each) => endsAttempt(each) && attemptIds.has(each.attemptId))
    ) {
      outlived.add(entry.escalationId)
    }
  }
  return outlived
}

export function endsAttempt(
  entry: LedgerEntry
): entry is Extract<LedgerEntry, { kind: 'attempt' | 'attempt-resolved' }> {
  return (
    entry.kind === 'attempt-resolved' ||
    (entry.kind === 'attempt' && entry.state === 'settled' && entry.effect !== 'indeterminate')
  )
}

/**
 * Brings this watcher's items in line with what is still yours to act on: ends the rest, and
 * replaces one from an earlier wait that would refuse every answer.
 */
export function reconcileOwnerItems(
  ledger: WatcherLedger,
  operations: readonly BlockedOperation[]
): void {
  const outlived = escalationsOutlivedByDispatch(ledger)
  const yours = operations.filter(
    (operation) =>
      operation.settled === null &&
      operation.responder.kind === 'user' &&
      !outlived.has(operation.subjectId)
  )
  const waiting = new Set(yours.map((operation) => operation.subjectId))
  endOwnerEscalationItems(ledger.watcherId, (escalationId) => !waiting.has(escalationId))
  for (const operation of yours) {
    const entry = getLatestEscalations(ledger).find(
      (candidate) => candidate.escalationId === operation.subjectId
    )
    if (operation.openedAtMs === null || !entry || !isOwnerDeviationEscalation(entry)) {
      continue
    }
    const holdKey = watcherHoldKey({ watcherId: ledger.watcherId, entryId: entry.escalationId })
    if (operation.allowedActions.includes('answer')) {
      if (hasAvatarItemOlderThan(holdKey, operation.openedAtMs)) {
        offerOwnerEscalation(ledger, entry, operation.openedAtMs)
      }
    } else if (
      operation.allowedActions.length === 0 &&
      decodeReason(entry.reason)?.handoff?.parks !== true &&
      hasAvatarItemWithoutOptions(holdKey)
    ) {
      // an earlier release offered it with no way to end it
      resolveAvatarItem(holdKey)
      offerOwnerEscalation(ledger, entry, operation.openedAtMs, false)
    }
  }
}

/** Offers a transferred escalation to the attention ledger, then records that it was. */
export function notifyOwnerHandoff(
  dependencies: DeviationRecordDependencies,
  watcherId: string,
  entry: OwnerDeviationEscalation
): void {
  const decoded = decodeReason(entry.reason)
  offerOwnerEscalation(dependencies.ledgerStore.read(watcherId), entry, entry.atMs)
  if (decoded?.handoff) {
    dependencies.ledgerStore.append(watcherId, {
      eventId: dependencies.createId(),
      watcherId,
      atMs: dependencies.now(),
      origin: 'owner',
      class: 'fact',
      kind: 'evidence',
      evidenceKind: OWNER_HANDOFF_NOTIFIED_EVIDENCE_KIND,
      payload: { operationId: decoded.handoff.operationId }
    })
  }
}

/** Marks a deviation as escalated to a human; the caller still owns the actual park transition. */
export function escalateDeviationToHuman(
  dependencies: DeviationRecordDependencies,
  watcherId: string,
  current: OwnerDeviationEscalation,
  note: string,
  options: { parks: boolean } = { parks: false }
): OwnerDeviationEscalation {
  const decoded = decodeReason(current.reason)
  const eventId = dependencies.createId()
  const entry: OwnerDeviationEscalation = {
    ...current,
    eventId,
    atMs: dependencies.now(),
    status: 'escalated',
    foldCount: current.foldCount + 1,
    reason: decoded
      ? encodeReason({ ...decoded, note, handoff: { operationId: eventId, parks: options.parks } })
      : note
  }
  dependencies.ledgerStore.append(watcherId, entry)
  notifyOwnerHandoff(dependencies, watcherId, entry)
  return entry
}

export function resolveDeviation(
  dependencies: DeviationRecordDependencies,
  watcherId: string,
  current: OwnerDeviationEscalation
): void {
  dependencies.ledgerStore.append(watcherId, {
    ...current,
    eventId: dependencies.createId(),
    atMs: dependencies.now(),
    status: 'resolved',
    foldCount: current.foldCount + 1
  })
}

/**
 * Retry-once budget: `foldCount` starts at 1 on the first owner wake, 2 once re-raised, so a
 * rejection or a stall observed at 2 means the retry was already spent and the next stop is a
 * human, not a third owner turn.
 */
export function deviationRetriesExhausted(entry: OwnerDeviationEscalation): boolean {
  return entry.foldCount >= 2
}
