// A chat's sends, from the moment Quirky records one until its durable receipt settles it. Each
// send is on disk before it leaves. When no answer arrives, the send is matched to its admission
// only from the owner's own authenticated reports, a pending row or a stream row naming its
// submission id. It goes out again, under its own id, only when it provably never reached the
// owner: it never left the socket, or the same owner streamed every event since it was sent without
// admitting it. Anything short of that leaves it unconfirmed and visible, and never resent.

import {
  MERCURY_MAX_PROMPT_BYTES,
  type MercuryChatHost,
  type MercuryLive,
  type MercurySubmitOutcome
} from './mercury-chat-contract'
import {
  readMercuryReceipt,
  type MercuryCursor,
  type MercuryReceipt
} from './mercury-chat-projection'
import {
  MercuryRpcError,
  MercuryRpcLostError,
  type MercuryEvent
} from './mercury-native-connection'
import { isRecord } from './mercury-owner-control'
import {
  mercuryTextDigest,
  newMercuryAdmission,
  type MercuryAdmissionState,
  type MercuryStoredAdmission,
  type MercuryStoredSession
} from './mercury-session-store'

const CATCH_UP_MS = 2_000
/** The owner no longer retains the admission, so nothing it holds can settle it. */
export const RECEIPT_NOT_RETAINED = 'receipt_not_retained'

/** How the last resume left the stream: `continuous` when it replayed from the saved cursor. */
export type MercuryResumeOutcome = {
  continuous: boolean
  lastSequence: number
  replayEpoch: string
  snapshot: Record<string, unknown>
}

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
  /** Where the chat's view of the stream stands now. */
  position(): MercuryCursor | null
  /** Resolves true once the view has applied the stream through `cursor`, false on timeout. */
  reached(cursor: MercuryCursor, timeoutMs: number): Promise<boolean>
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
  /** Texts of sends this process made and has no admission id for yet; never persisted. */
  private readonly unsentTexts = new Map<string, string>()
  /** Sends whose owner has streamed every event since they left without a sign of admitting
   *  them; any break in that view removes a send from here. In memory only. */
  private readonly unbroken = new Set<string>()
  private readonly receipts = new Map<string, MercuryReceipt>()

  constructor(private readonly chat: MercurySubmissionChat) {}

  /** Whether the owner may hold work for a send that it has not answered yet. */
  holdsUnanswered(submissionId: string): boolean {
    return this.unsentTexts.has(submissionId)
  }

  /** The view of the stream broke: an owner change, a fresh snapshot, an epoch or a replay gap. */
  streamBroken(): void {
    this.unbroken.clear()
  }

  /** Learns the admission of a send from the owner's stream before its answer arrives. */
  observe(event: MercuryEvent): void {
    if (event.type === 'session.info') {
      void this.adoptPending(pendingRows(event.payload)).catch(() => {})
      return
    }
    const named = event.admissionId
    if (named && !this.chat.record.admissions.some((entry) => entry.admissionId === named)) {
      // an admission Quirky can't place could be one of its unanswered sends
      this.streamBroken()
    }
  }

  async submit(text: string, options: { queue?: boolean } = {}): Promise<MercurySubmitOutcome> {
    if (Buffer.byteLength(text, 'utf8') > MERCURY_MAX_PROMPT_BYTES) {
      throw new Error('That message is larger than Mercury accepts.')
    }
    await this.chat.attach()
    this.chat.attached()
    const { record, host } = this.chat
    const queue = options.queue ?? record.admissions.some((entry) => isActiveAdmission(entry.state))
    const admission = newMercuryAdmission(text, host.now())
    record.admissions.push(admission)
    this.unsentTexts.set(admission.submissionId, text)
    // the submission exists on disk before it can exist on the owner
    await this.chat.save()
    host.onSettlementChanged()
    return this.send(admission, text, queue)
  }

  /** Sends an unanswered submission again under its own id, only once that is proven safe. */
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
    if (
      admission.state !== 'unknown' ||
      !admission.admissionId ||
      admission.outcome === RECEIPT_NOT_RETAINED
    ) {
      throw new Error('Only a turn the owner holds as unknown can be resolved.')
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
  async reconcile(live: MercuryLive, resume: MercuryResumeOutcome): Promise<void> {
    if (!resume.continuous) {
      this.streamBroken()
    }
    const snapshotInfo = isRecord(resume.snapshot.info) ? resume.snapshot.info : {}
    await this.adoptPending([...pendingRows(resume.snapshot), ...pendingRows(snapshotInfo)])
    for (const admission of Array.from(this.chat.record.admissions)) {
      if (admission.state === 'terminal' || !this.chat.attachedOn(live)) {
        continue
      }
      if (admission.admissionId) {
        await this.refresh(live, admission)
      } else {
        await this.settleUnanswered(live, admission, resume)
      }
      if (admission.cancelRequested && isActiveAdmission(admission.state)) {
        await this.sendCancel(admission)
      }
    }
    this.chat.host.onSettlementChanged()
  }

  private async settleUnanswered(
    live: MercuryLive,
    admission: MercuryStoredAdmission,
    resume: MercuryResumeOutcome
  ): Promise<void> {
    const text = this.unsentTexts.get(admission.submissionId)
    if (admission.sentOn === null) {
      if (text !== undefined) {
        // it never reached a socket, so this is its first send
        await this.send(admission, text, false)
        return
      }
      admission.state = 'terminal'
      admission.outcome = 'not_sent'
      await this.chat.save()
      return
    }
    if (text !== undefined && (await this.provenUnadmitted(live, admission, resume))) {
      await this.send(admission, text, false)
      return
    }
    // nothing the owner reports holds this send, so the owner need not be kept for it
    this.unsentTexts.delete(admission.submissionId)
    if (!admission.unconfirmed) {
      admission.unconfirmed = true
      await this.chat.save()
    }
    this.chat.showUnconfirmed(admission)
  }

  /** The same owner streamed every event from just before the send through this resume, and
   *  none of them, nor its pending rows, named an admission Quirky can't place. */
  private async provenUnadmitted(
    live: MercuryLive,
    admission: MercuryStoredAdmission,
    resume: MercuryResumeOutcome
  ): Promise<boolean> {
    const sentOn = admission.sentOn
    if (
      !sentOn?.cursor ||
      !resume.continuous ||
      !this.unbroken.has(admission.submissionId) ||
      sentOn.instanceId !== live.lease.instanceId ||
      sentOn.authorityEpoch !== live.lease.authorityEpoch ||
      sentOn.cursor.replayEpoch !== resume.replayEpoch
    ) {
      return false
    }
    const caughtUp = await this.chat.reached(
      { lastSequence: resume.lastSequence, replayEpoch: resume.replayEpoch },
      CATCH_UP_MS
    )
    return caughtUp && this.unbroken.has(admission.submissionId) && admission.admissionId === null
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
      this.chat.receiptApplied(admission, {
        admissionId: admission.admissionId ?? '',
        status: 'unknown',
        outcome: RECEIPT_NOT_RETAINED,
        executionGeneration: admission.executionGeneration ?? 0,
        authorityEpoch: admission.authorityEpoch ?? 0,
        sequence: null,
        resultText: null,
        unknownExecution: false
      })
    }
  }

  private async send(
    admission: MercuryStoredAdmission,
    text: string,
    queue: boolean
  ): Promise<MercurySubmitOutcome> {
    const { submissionId } = admission
    const live = this.chat.attached()
    admission.sentOn = {
      instanceId: live.lease.instanceId,
      authorityEpoch: live.lease.authorityEpoch,
      cursor: this.chat.position()
    }
    await this.chat.save()
    this.unbroken.add(submissionId)
    try {
      const reply = await live.connection.request('prompt.submit', {
        session_id: this.chat.sessionId(),
        submission_id: submissionId,
        text,
        ...(queue ? { queued: true } : {})
      })
      const receipt = readMercuryReceipt(reply)
      if (!receipt) {
        return { state: 'unconfirmed', submissionId }
      }
      await this.adopt(admission, receipt)
      return { state: 'admitted', submissionId, receipt }
    } catch (error) {
      if (error instanceof MercuryRpcLostError) {
        if (error.lost === 'unsent') {
          admission.sentOn = null
          await this.chat.save()
        }
        return { state: 'unconfirmed', submissionId }
      }
      if (!(error instanceof MercuryRpcError)) {
        throw error
      }
      // a refusal before admission: the owner recorded nothing, so nothing runs
      this.unsentTexts.delete(submissionId)
      this.unbroken.delete(submissionId)
      admission.state = 'terminal'
      admission.outcome = `rejected:${error.reason ?? error.code}`
      admission.updatedAt = this.chat.host.now()
      await this.chat.save()
      this.chat.host.onSettlementChanged()
      return { state: 'rejected', submissionId, reason: error.reason ?? 'refused' }
    }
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
    this.unbroken.delete(admission.submissionId)
    this.receipts.set(admission.submissionId, receipt)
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

/** The owner's non-terminal receipts that name their submission id, from a snapshot or an info. */
function pendingRows(value: Record<string, unknown>): Record<string, unknown>[] {
  return (Array.isArray(value.pending) ? value.pending : []).filter(
    (row): row is Record<string, unknown> =>
      isRecord(row) && typeof row.submission_id === 'string' && typeof row.admission_id === 'string'
  )
}
