// A chat's sends, from the moment Quirky records one until its durable receipt settles it. Each
// send is on disk before it leaves; an answer that never arrives leaves it unconfirmed, and it is
// sent again only under its own submission id, by this process while it still holds the text, or
// by an explicit retry. The owner returns the original receipt for a submission it already took.

import {
  MERCURY_MAX_PROMPT_BYTES,
  type MercuryChatHost,
  type MercuryLive,
  type MercurySubmitOutcome
} from './mercury-chat-contract'
import { readMercuryReceipt, type MercuryReceipt } from './mercury-chat-projection'
import { MercuryRpcError, MercuryRpcLostError } from './mercury-native-connection'
import { isRecord } from './mercury-owner-control'
import {
  mercuryTextDigest,
  newMercuryAdmission,
  type MercuryAdmissionState,
  type MercuryStoredAdmission,
  type MercuryStoredSession
} from './mercury-session-store'

/** What the submissions need of the chat they belong to. */
export type MercurySubmissionChat = {
  readonly record: MercuryStoredSession
  readonly host: MercuryChatHost
  attach(): Promise<void>
  /** The connection the chat is attached on; it throws when the chat is not attached. */
  attached(): MercuryLive
  /** Whether the chat is still attached on `live`, without throwing. */
  attachedOn(live: MercuryLive): boolean
  sessionId(): string
  save(): Promise<void>
  /** Shows what a receipt settles, after its record was updated. */
  receiptApplied(admission: MercuryStoredAdmission, receipt: MercuryReceipt): void
  noteCancelRequested(admissionId: string): void
}

export function isActiveAdmission(state: MercuryAdmissionState): boolean {
  return state === 'queued' || state === 'started' || state === 'parked'
}

export class MercuryChatSubmissions {
  /** Texts of sends this process made and has no admission id for yet; never persisted. */
  private readonly unsentTexts = new Map<string, string>()

  constructor(private readonly chat: MercurySubmissionChat) {}

  /** Whether the owner may hold work for a send that it has not answered yet. */
  holdsUnanswered(submissionId: string): boolean {
    return this.unsentTexts.has(submissionId)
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

  /** Sends a submission again under its own id, as an explicit choice once its answer was lost. */
  async retry(submissionId: string, text: string): Promise<MercurySubmitOutcome> {
    const admission = this.find(submissionId)
    if (admission.state !== 'submitting' || admission.admissionId !== null) {
      throw new Error('Only a send whose answer was lost can be sent again.')
    }
    if (mercuryTextDigest(text) !== admission.textDigest) {
      throw new Error('A retried send must carry exactly the text it was first sent with.')
    }
    await this.chat.attach()
    this.chat.attached()
    this.unsentTexts.set(submissionId, text)
    return this.send(admission, text, false)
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
      throw new Error('Only a turn whose outcome Mercury could not prove can be resolved.')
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
    const pending = (Array.isArray(snapshot.pending) ? snapshot.pending : []).filter(isRecord)
    for (const admission of [...this.chat.record.admissions]) {
      if (admission.state === 'terminal' || !this.chat.attachedOn(live)) {
        continue
      }
      if (admission.admissionId) {
        await this.refresh(live, admission)
      } else {
        const row = pending.find((entry) => entry.submission_id === admission.submissionId)
        const text = this.unsentTexts.get(admission.submissionId)
        if (row) {
          await this.adopt(admission, readMercuryReceipt(row))
        } else if (text !== undefined) {
          // the same submission id: the owner returns its receipt if it took the first send
          await this.send(admission, text, false)
        }
      }
      if (admission.cancelRequested && isActiveAdmission(admission.state)) {
        await this.sendCancel(admission)
      }
    }
    this.chat.host.onSettlementChanged()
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
      // the owner no longer knows the admission, so nothing proves how it ended
      admission.state = 'unknown'
      await this.chat.save()
    }
  }

  private async send(
    admission: MercuryStoredAdmission,
    text: string,
    queue: boolean
  ): Promise<MercurySubmitOutcome> {
    const { submissionId } = admission
    try {
      const reply = await this.chat.attached().connection.request('prompt.submit', {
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
        return { state: 'unconfirmed', submissionId }
      }
      if (!(error instanceof MercuryRpcError)) {
        throw error
      }
      // a refusal before admission: the owner recorded nothing, so nothing runs
      this.unsentTexts.delete(submissionId)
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
    admission.admissionId = receipt.admissionId
    if (admission.state !== 'terminal') {
      admission.state = receipt.status
      admission.outcome = receipt.outcome
    }
    admission.authorityEpoch = receipt.authorityEpoch
    admission.executionGeneration = receipt.executionGeneration
    admission.updatedAt = this.chat.host.now()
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
