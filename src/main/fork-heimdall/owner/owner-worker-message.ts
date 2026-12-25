import type { MessageWorkerIntervention } from '../../../shared/fork-heimdall/owner/intervention'
import { WorkerPromptUndeliverableError } from '../orchestration/orchestration-adapter'
import {
  ownerDeviationWakeToken,
  resolveDeviation,
  type DeviationRecordDependencies,
  type OwnerDeviationEscalation
} from './deviation-ledger'
import { ownerSendRecorded, recordOwnerSendOnce, type OwnerSend } from './owner-send-record'

/**
 * Delivers an owner's reply to a stalled worker and settles the stall. Returns null once delivered,
 * or the reason a human must take over when the worker could not safely receive it.
 */
export async function applyOwnerWorkerMessage(
  deps: {
    ledgerRecord: DeviationRecordDependencies
    messageWorker(dispatchId: string, message: string, beforeWrite: () => void): Promise<void>
  },
  watcherId: string,
  pending: OwnerDeviationEscalation,
  move: MessageWorkerIntervention
): Promise<string | null> {
  const send: OwnerSend = {
    evidenceKind: 'owner-worker-message-sending',
    wakeToken: ownerDeviationWakeToken(pending)
  }
  if (ownerSendRecorded(deps.ledgerRecord, watcherId, send)) {
    return `The owner's reply may already have reached the worker, so it was not sent again. Owner reply: ${move.message}`
  }
  try {
    // Recorded at the first byte, so a proven refusal before typing leaves nothing behind.
    await deps.messageWorker(move.dispatchId, move.message, () => {
      recordOwnerSendOnce(deps.ledgerRecord, watcherId, send)
    })
  } catch (error) {
    if (!(error instanceof WorkerPromptUndeliverableError)) {
      throw error
    }
    return `The owner's reply could not be delivered: ${error.message}. Owner reply: ${move.message}`
  }
  resolveDeviation(deps.ledgerRecord, watcherId, pending)
  return null
}
