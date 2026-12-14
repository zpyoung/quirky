import type { AgentJournalSubmission } from '../../shared/agent-session-journal-types'
import { mercuryAdmissionProvablyUnsent } from '../mercury/mercury-chat-submissions'
import type { MercuryStoredAdmission } from '../mercury/mercury-session-store'
import type { BotReceiptLookup } from './bot-delivery-attempt'

/** What is known about one send, gathered after the fact. */
export type BotReceiptEvidence = {
  /** Who the attempt went to, as saved before it left. */
  receiver: 'claude' | 'mercury'
  /** Whether the host still holds the chat's record. */
  hostRecord: boolean
  /** The host journal's write-ahead row for the send, if it still holds one. */
  submission: AgentJournalSubmission | undefined
  /** Mercury's record under the send's stable submission id: null when Mercury holds none,
   *  undefined when it couldn't be asked. */
  mercury?: MercuryStoredAdmission | null
}

/**
 * What one send proves. Only positive evidence settles it: an admission Mercury authenticated, a
 * refusal recorded before admission, a send that provably never left, or, for Claude, the host
 * journal's own answer. A record that is missing, evicted or unreadable proves nothing, so the send
 * stays unknown and is never sent again on its own.
 */
export function botReceiptFromEvidence(evidence: BotReceiptEvidence): BotReceiptLookup {
  const { receiver, hostRecord, submission, mercury } = evidence
  if (receiver === 'mercury') {
    if (
      mercury?.admissionId &&
      mercury.executionGeneration !== null &&
      mercury.authorityEpoch !== null
    ) {
      return {
        state: 'accepted',
        receipt: {
          kind: 'mercury',
          clientMessageId: submission?.clientMessageId ?? null,
          admissionId: mercury.admissionId,
          executionGeneration: mercury.executionGeneration,
          authorityEpoch: mercury.authorityEpoch
        }
      }
    }
    if (mercury && mercuryAdmissionProvablyUnsent(mercury)) {
      return { state: 'absent' }
    }
    // the adapter refuses before Mercury records anything, so only then does a host refusal stand
    return mercury === null && hostRecord && submission?.dispatchState === 'rejected'
      ? { state: 'absent' }
      : { state: 'unknown' }
  }
  if (!hostRecord || submission === undefined) {
    return { state: 'unknown' }
  }
  switch (submission.dispatchState) {
    case 'accepted':
      return {
        state: 'accepted',
        receipt: { kind: 'host', clientMessageId: submission.clientMessageId }
      }
    case 'rejected':
      return { state: 'absent' }
    case 'pending':
    case 'unknown':
      return { state: 'unknown' }
  }
}
