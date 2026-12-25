// A chat's sends, from the moment Quirky records one until its durable receipt settles it. Each
// send is on disk before it leaves. A send goes out at most once, and again only when it provably
// never left this process: the socket wasn't open. When no answer arrives, or the owner answers
// with anything but a refusal it raises before it records an admission, the send is unconfirmed:
// it stays visible, is never resent, and is matched to its admission only when the owner itself
// reports a pending row naming its submission id, however late that comes.

import {
  MERCURY_MAX_PROMPT_BYTES,
  type MercuryChatHost,
  type MercuryLive,
  type MercurySubmitOutcome
} from './mercury-chat-contract'
import { readMercuryReceipt, type MercuryReceipt } from './mercury-chat-projection'
import {
  MercuryRpcError,
  MercuryRpcLostError,
  type MercuryEvent
} from './mercury-native-connection'
import { isRecord } from './mercury-owner-control'
import type { MercurySubmissionSpend } from './mercury-spend-turn'
import {
  mercuryTextDigest,
  newMercuryAdmission,
  type MercuryAdmissionState,
  type MercuryStoredAdmission,
  type MercuryStoredSession
} from './mercury-session-store'

/** Refusals the owner raises before it records an admission, from the fork's submit path; an
 *  internal error or a conflict can follow the record, so neither proves nothing was admitted. */
const PRE_ADMISSION_REFUSALS = new Set([
  'client_busy',
  'invalid_params',
  'not_found',
  'owner_changed',
  'owner_draining',
  'provider_configuration',
  'queue_full',
  'revision_conflict',
  'session_busy',
  'shutdown',
  'spend_grant_invalid',
  'spend_grant_not_allowed',
  'spend_grant_required',
  'spend_grant_unsupported',
  'stale_route',
  'unsupported_capability',
  'unsupported_control'
])
const PRE_ADMISSION_CODES = new Set([-32602, 4403])

/** The owner no longer retains the admission, so nothing it holds can settle it. */
export const RECEIPT_NOT_RETAINED = 'receipt_not_retained'

/** What the submissions need of the chat they belong to. */
export type MercurySubmissionChat = {
  readonly record: MercuryStoredSession
  readonly host: MercuryChatHost
  attach(): Promise<void>
  /** A fresh resume on the live connection, which reconciles again. */
  reattach(): Promise<void>
  /** The connection the chat is attached on; it throws when the chat is not attached. */
  attached(): MercuryLive
  /** Whether the chat is still attached on `live`, without throwing. */
  attachedOn(live: MercuryLive): boolean
  sessionId(): string
  /** Readies the session on `live` for work that starts at once; it throws when it can't. */
  beforeNewWork(live: MercuryLive): Promise<void>
  save(): Promise<void>
  /** Shows what a receipt settles, after its record was updated. */
  receiptApplied(admission: MercuryStoredAdmission, receipt: MercuryReceipt): void
  /** Shows, or clears, the notice that a send's fate is unproven. */
  showUnconfirmed(admission: MercuryStoredAdmission): void
  noteCancelRequested(admissionId: string): void
}

export class MercuryUnconfirmedSendError extends Error {
  constructor() {
    super(
      "Mercury never answered this send, and Quirky can't prove it didn't run, so it wasn't sent again."
    )
  }
}

export function isActiveAdmission(state: MercuryAdmissionState): boolean {
  return state === 'queued' || state === 'started' || state === 'parked'
}

export class MercuryChatSubmissions {
  /** Texts of sends this process made and has no admission id for yet; never persisted. Once a
   *  send left, its entry only keeps the owner that may be running it from being reclaimed. */
  private readonly unsentTexts = new Map<string, string>()
  private readonly receipts = new Map<string, MercuryReceipt>()
  /** How each send this process made may spend; never persisted, so a restart grants nothing. */
  private readonly spending = new Map<string, MercurySubmissionSpend>()

  constructor(private readonly chat: MercurySubmissionChat) {}

  /** Whether the owner may hold work for a send that it has not answered yet. */
  holdsUnanswered(submissionId: string): boolean {
    return this.unsentTexts.has(submissionId)
  }

  /** Learns the admission of an unanswered send from the owner's own pending rows on the stream,
   *  including one it admitted long after the send was given up on. */
  observe(event: MercuryEvent): void {
    if (event.type === 'session.info') {
      void this.adoptPending(pendingRows(event.payload)).catch(() => {})
    }
  }

  /** Sends `text` once. A named `submissionId` the chat already holds is never sent again while it
   *  might have been admitted: it answers from its record, and goes out again under the same id
   *  only after the owner refused it before admission. */
  async submit(
    text: string,
    options: { queue?: boolean; submissionId?: string; spend?: MercurySubmissionSpend } = {}
  ): Promise<MercurySubmitOutcome> {
    if (Buffer.byteLength(text, 'utf8') > MERCURY_MAX_PROMPT_BYTES) {
      throw new Error('That message is larger than Mercury accepts.')
    }
    await this.chat.attach()
    this.chat.attached()
    const { record, host } = this.chat
    const queue = options.queue ?? record.admissions.some((entry) => isActiveAdmission(entry.state))
    const prior = options.submissionId
      ? record.admissions.find((entry) => entry.submissionId === options.submissionId)
      : undefined
    if (prior && prior.textDigest !== mercuryTextDigest(text)) {
      throw new Error('That submission id already names a different message.')
    }
    if (prior && !mercuryAdmissionProvablyUnsent(prior)) {
      return this.answerFromRecord(prior)
    }
    if (!queue) {
      await this.chat.beforeNewWork(this.chat.attached())
    }
    if (prior) {
      record.admissions.splice(record.admissions.indexOf(prior), 1)
    }
    const admission = newMercuryAdmission(text, host.now(), options.submissionId)
    record.admissions.push(admission)
    this.unsentTexts.set(admission.submissionId, text)
    if (options.spend) {
      this.spending.set(admission.submissionId, options.spend)
    }
    // the submission exists on disk before it can exist on the owner
    await this.chat.save()
    host.onSettlementChanged()
    return this.send(admission, text, queue)
  }

  private answerFromRecord(admission: MercuryStoredAdmission): MercurySubmitOutcome {
    const { submissionId } = admission
    const receipt = this.receipts.get(submissionId)
    if (admission.admissionId && receipt) {
      return { state: 'admitted', submissionId, receipt }
    }
    if (
      admission.admissionId &&
      admission.executionGeneration !== null &&
      admission.authorityEpoch !== null
    ) {
      return {
        state: 'admitted',
        submissionId,
        receipt: {
          admissionId: admission.admissionId,
          status: admission.state === 'submitting' ? 'queued' : admission.state,
          outcome: admission.outcome,
          executionGeneration: admission.executionGeneration,
          authorityEpoch: admission.authorityEpoch,
          sequence: null,
          resultText: null,
          unknownExecution: false
        }
      }
    }
    return { state: 'unconfirmed', submissionId }
  }

  /** Asks the owner again about an unanswered send. It goes out only if it never left this
   *  process; otherwise it is matched to a pending row or MercuryUnconfirmedSendError is thrown. */
  async retry(submissionId: string, text: string): Promise<MercurySubmitOutcome> {
    const admission = this.find(submissionId)
    if (admission.state !== 'submitting' || admission.admissionId !== null) {
      throw new Error('Only a send whose answer was lost can be sent again.')
    }
    if (mercuryTextDigest(text) !== admission.textDigest) {
      throw new Error('A retried send must carry exactly the text it was first sent with.')
    }
    this.unsentTexts.set(submissionId, text)
    await this.chat.reattach()
    const settled = this.find(submissionId)
    const receipt = this.receipts.get(submissionId)
    if (settled.admissionId && receipt) {
      return { state: 'admitted', submissionId, receipt }
    }
    if (settled.state === 'terminal') {
      return { state: 'rejected', submissionId, reason: settled.outcome ?? 'refused' }
    }
    throw new MercuryUnconfirmedSendError()
  }

  /** Stops one submission: a queued one is withdrawn, a running one is interrupted at its own
   *  generation, so a stop can never land on a newer turn. One without an admission id yet is
   *  stopped as soon as reconciliation names it. */
  async cancel(submissionId: string): Promise<void> {
    const admission = this.find(submissionId)
    admission.cancelRequested = true
    if (admission.admissionId) {
      this.chat.noteCancelRequested(admission.admissionId)
    }
    await this.chat.save()
    await this.chat.attach()
    await this.sendCancel(admission)
  }

  /** Records an unknown outcome as interrupted, after a person checked its effects. */
  async resolveUnknown(submissionId: string): Promise<void> {
    const admission = this.find(submissionId)
    if (admission.state !== 'unknown' || !admission.admissionId) {
      throw new Error('Only a turn whose outcome is unknown can be resolved.')
    }
    if (admission.outcome === RECEIPT_NOT_RETAINED) {
      // the owner holds nothing to resolve, so Quirky's record is the only one left to settle
      await this.adopt(admission, unretainedReceipt(admission, 'terminal', 'interrupted'))
      return
    }
    await this.chat.attach()
    const reply = await this.chat.attached().connection.request('prompt.resolve_unknown', {
      session_id: this.chat.sessionId(),
      admission_id: admission.admissionId,
      execution_generation: admission.executionGeneration ?? 0
    })
    await this.adopt(admission, readMercuryReceipt(reply))
  }

  /** Brings every unsettled submission up to its durable receipt; nothing is sent twice. */
  async reconcile(live: MercuryLive, snapshot: Record<string, unknown>): Promise<void> {
    const snapshotInfo = isRecord(snapshot.info) ? snapshot.info : {}
    await this.adoptPending([...pendingRows(snapshot), ...pendingRows(snapshotInfo)])
    for (const admission of Array.from(this.chat.record.admissions)) {
      if (admission.state === 'terminal' || !this.chat.attachedOn(live)) {
        continue
      }
      await (admission.admissionId
        ? this.refresh(live, admission)
        : this.settleUnanswered(live, admission))
      if (admission.cancelRequested && isActiveAdmission(admission.state)) {
        await this.sendCancel(admission)
      }
    }
    this.chat.host.onSettlementChanged()
  }

  private async settleUnanswered(
    live: MercuryLive,
    admission: MercuryStoredAdmission
  ): Promise<void> {
    const text = this.unsentTexts.get(admission.submissionId)
    const { sentOn } = admission
    if (sentOn !== null) {
      if (
        sentOn.instanceId !== live.lease.instanceId ||
        sentOn.authorityEpoch !== live.lease.authorityEpoch
      ) {
        // the owner it went to is gone, and this one reports no pending row for it
        this.unsentTexts.delete(admission.submissionId)
        if (admission.authorityEpoch === null) {
          admission.authorityEpoch = live.lease.authorityEpoch
          admission.unconfirmed = true
          await this.chat.save()
        }
      }
      await this.markUnconfirmed(admission)
    } else if (text !== undefined) {
      // it never reached a socket, so this is its first send
      await this.send(admission, text, false)
    } else {
      admission.state = 'terminal'
      admission.outcome = 'not_sent'
      await this.chat.save()
    }
  }

  /** Nothing the owner has reported settles this send: it stays visible and is never resent. */
  private async markUnconfirmed(admission: MercuryStoredAdmission): Promise<void> {
    if (admission.admissionId !== null) {
      return
    }
    if (!admission.unconfirmed) {
      admission.unconfirmed = true
      await this.chat.save()
    }
    this.chat.showUnconfirmed(admission)
  }

  private async adoptPending(rows: Record<string, unknown>[]): Promise<void> {
    for (const row of rows) {
      const admission = this.chat.record.admissions.find(
        (entry) => entry.admissionId === null && entry.submissionId === row.submission_id
      )
      if (admission) {
        await this.adopt(admission, readMercuryReceipt(row))
      }
    }
  }

  private async refresh(live: MercuryLive, admission: MercuryStoredAdmission): Promise<void> {
    try {
      const reply = await live.connection.request('prompt.receipt', {
        session_id: this.chat.sessionId(),
        admission_id: admission.admissionId,
        include_result: true
      })
      await this.adopt(admission, readMercuryReceipt(reply))
    } catch (error) {
      if (!(error instanceof MercuryRpcError) || error.reason !== 'not_found') {
        throw error
      }
      // the owner no longer retains the admission, so nothing proves how it ended
      admission.state = 'unknown'
      admission.outcome = RECEIPT_NOT_RETAINED
      await this.chat.save()
      this.chat.receiptApplied(
        admission,
        unretainedReceipt(admission, 'unknown', RECEIPT_NOT_RETAINED)
      )
    }
  }

  private async send(
    admission: MercuryStoredAdmission,
    text: string,
    queue: boolean
  ): Promise<MercurySubmitOutcome> {
    const { submissionId } = admission
    const live = this.chat.attached()
    const spend = this.spending.get(submissionId)
    const authorized = spend
      ? spend.authorize({
          sessionId: this.chat.sessionId(),
          submissionId,
          hard: live.connection.spendMode === 'hard'
        })
      : live.connection.spendMode === 'hard'
        ? { refused: 'grant-missing' as const }
        : { token: null }
    if ('refused' in authorized) {
      // nothing left this process, so the send ends here with the reason it may not spend
      return this.refuseLocally(admission, `spend_refused:${authorized.refused}`)
    }
    admission.sentOn = {
      instanceId: live.lease.instanceId,
      authorityEpoch: live.lease.authorityEpoch
    }
    await this.chat.save()
    try {
      const reply = await live.connection.request('prompt.submit', {
        session_id: this.chat.sessionId(),
        submission_id: submissionId,
        text,
        ...(queue ? { queued: true } : {}),
        ...(authorized.token ? { spend_grant: authorized.token } : {})
      })
      const receipt = readMercuryReceipt(reply)
      if (!receipt) {
        await this.markUnconfirmed(admission)
        return { state: 'unconfirmed', submissionId }
      }
      await this.adopt(admission, receipt)
      return { state: 'admitted', submissionId, receipt }
    } catch (error) {
      const adopted = this.receipts.get(submissionId)
      if (admission.admissionId !== null && adopted) {
        // the owner's own pending row named it while the answer was outstanding
        return { state: 'admitted', submissionId, receipt: adopted }
      }
      if (error instanceof MercuryRpcLostError && error.lost === 'unsent') {
        admission.sentOn = null
        admission.authorityEpoch = null
        await this.chat.save()
        return { state: 'unconfirmed', submissionId }
      }
      if (!(error instanceof MercuryRpcError) && !(error instanceof MercuryRpcLostError)) {
        throw error
      }
      if (error instanceof MercuryRpcLostError || !refusedBeforeAdmission(error)) {
        await this.markUnconfirmed(admission)
        return { state: 'unconfirmed', submissionId }
      }
      // a refusal before admission: the owner recorded nothing, so nothing runs
      return this.refuseLocally(
        admission,
        `rejected:${error.reason ?? error.code}`,
        error.reason ?? 'refused'
      )
    }
  }

  private async refuseLocally(
    admission: MercuryStoredAdmission,
    outcome: string,
    reason = outcome
  ): Promise<MercurySubmitOutcome> {
    this.unsentTexts.delete(admission.submissionId)
    this.spending.get(admission.submissionId)?.close()
    this.spending.delete(admission.submissionId)
    admission.state = 'terminal'
    admission.outcome = outcome
    admission.updatedAt = this.chat.host.now()
    await this.chat.save()
    this.chat.host.onSettlementChanged()
    return { state: 'rejected', submissionId: admission.submissionId, reason }
  }

  private async sendCancel(admission: MercuryStoredAdmission): Promise<void> {
    if (!admission.admissionId || !isActiveAdmission(admission.state)) {
      return
    }
    const { connection } = this.chat.attached()
    if (admission.state === 'started') {
      await connection.request('session.interrupt', {
        session_id: this.chat.sessionId(),
        execution_generation: admission.executionGeneration ?? 0
      })
      return
    }
    const reply = await connection.request('prompt.cancel', {
      session_id: this.chat.sessionId(),
      admission_id: admission.admissionId
    })
    await this.adopt(admission, readMercuryReceipt(reply))
  }

  private async adopt(
    admission: MercuryStoredAdmission,
    receipt: MercuryReceipt | null
  ): Promise<void> {
    if (!receipt) {
      return
    }
    this.unsentTexts.delete(admission.submissionId)
    this.receipts.set(admission.submissionId, receipt)
    const spend = this.spending.get(admission.submissionId)
    spend?.admitted(receipt.admissionId)
    if (receipt.status === 'terminal' || receipt.status === 'unknown') {
      spend?.close()
      this.spending.delete(admission.submissionId)
    }
    admission.admissionId = receipt.admissionId
    if (admission.state !== 'terminal') {
      admission.state = receipt.status
      admission.outcome = receipt.outcome
    }
    admission.authorityEpoch = receipt.authorityEpoch
    admission.executionGeneration = receipt.executionGeneration
    admission.updatedAt = this.chat.host.now()
    if (admission.unconfirmed) {
      admission.unconfirmed = false
      this.chat.showUnconfirmed(admission)
    }
    this.chat.receiptApplied(admission, receipt)
    await this.chat.save()
    this.chat.host.onSettlementChanged()
  }

  private find(submissionId: string): MercuryStoredAdmission {
    const admission = this.chat.record.admissions.find(
      (entry) => entry.submissionId === submissionId
    )
    if (!admission) {
      throw new Error('Quirky has no record of that Mercury submission.')
    }
    return admission
  }
}

/** What Quirky's record says of an admission the owner no longer holds a receipt for. */
function unretainedReceipt(
  admission: MercuryStoredAdmission,
  status: 'unknown' | 'terminal',
  outcome: string
): MercuryReceipt {
  return {
    admissionId: admission.admissionId ?? '',
    status,
    outcome,
    executionGeneration: admission.executionGeneration ?? 0,
    authorityEpoch: admission.authorityEpoch ?? 0,
    sequence: null,
    resultText: null,
    unknownExecution: false
  }
}

/** The owner's non-terminal receipts that name their submission id, from a snapshot or an info. */
function pendingRows(value: Record<string, unknown>): Record<string, unknown>[] {
  return (Array.isArray(value.pending) ? value.pending : []).filter(
    (row): row is Record<string, unknown> =>
      isRecord(row) && typeof row.submission_id === 'string' && typeof row.admission_id === 'string'
  )
}

/** A settled send the owner holds nothing for: refused before admission, or never sent at all. */
export function mercuryAdmissionProvablyUnsent(admission: MercuryStoredAdmission): boolean {
  return (
    admission.state === 'terminal' &&
    admission.admissionId === null &&
    ((admission.outcome ?? '').startsWith('rejected:') || admission.outcome === 'not_sent')
  )
}

function refusedBeforeAdmission(error: MercuryRpcError): boolean {
  return PRE_ADMISSION_CODES.has(error.code) || PRE_ADMISSION_REFUSALS.has(error.reason ?? '')
}
