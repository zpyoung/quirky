import type { AgentJournalSubmission } from '../../shared/agent-session-journal-types'
import { mercuryAdmissionProvablyUnsent } from '../mercury/mercury-chat-submissions'
import type { MercuryStoredAdmission } from '../mercury/mercury-session-store'
import type { BotReceiptLookup } from './bot-delivery-attempt'

/**
 * What one host send proves, from the host journal's write-ahead row and, for a Mercury chat, the
 * owner's admission. An admission id is proof Mercury took the turn; a refusal before admission or
 * a send that never left is proof it did not; anything else stays unknown. `firstPrompt` asks about
 * a new chat's seed, whose missing row means the chat started without one being sent yet.
 */
export function botReceiptFromJournal(
  submission: AgentJournalSubmission | undefined,
  mercury: MercuryStoredAdmission | null,
  firstPrompt: boolean
): BotReceiptLookup {
  if (mercury?.admissionId) {
    return {
      state: 'accepted',
      receipt: {
        kind: 'mercury',
        clientMessageId: submission?.clientMessageId ?? null,
        admissionId: mercury.admissionId,
        executionGeneration: mercury.executionGeneration ?? 0,
        authorityEpoch: mercury.authorityEpoch ?? 0
      }
    }
  }
  if (mercury && mercuryAdmissionProvablyUnsent(mercury)) {
    return { state: 'absent' }
  }
  if (submission === undefined) {
    return firstPrompt ? { state: 'unknown' } : { state: 'absent' }
  }
  switch (submission.dispatchState) {
    case 'accepted':
      return mercury === null
        ? {
            state: 'accepted',
            receipt: { kind: 'host', clientMessageId: submission.clientMessageId }
          }
        : { state: 'unknown' }
    case 'rejected':
      return { state: 'absent' }
    case 'pending':
    case 'unknown':
      return { state: 'unknown' }
  }
}
