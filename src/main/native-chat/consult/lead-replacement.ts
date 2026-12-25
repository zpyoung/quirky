// What works for a chat beside its own agent, for when another chat goes on with its request.

import { agentJournalSubmissionKey } from '../../../shared/agent-session-journal-item-key'
import { newestOwnerMessageId } from './consult-budget'
import type { Consult } from './consult-model'
import type { HostConsultService } from './consult-service'
import { waitForConsultEnvelope } from './consult-wait-envelope'

export type LeadReplacement = {
  /** Whether anything works for the chat now. */
  isWorking: (leadSessionId: string) => boolean
  /** Whether nothing works for it, is about to, or still owes it a result. */
  isClear: (leadSessionId: string) => boolean
  /** Stops all of it and drops what it would still say. False while a program isn't proven gone.
   *  Never call it from the chat's lane: what it waits for may need that lane. */
  clear: (leadSessionId: string) => Promise<boolean>
  /** Counts the consults the chat's newest message used for the first message of another chat. */
  carryBudget: (
    leadSessionId: string,
    to: { sessionId: string; messageId: string }
  ) => Promise<void>
}

const SETTLE_MS = 30_000

export function createLeadReplacement({
  engine,
  debates,
  cancelInFlight
}: Pick<HostConsultService, 'engine' | 'debates' | 'cancelInFlight'>): LeadReplacement {
  const open = (leadSessionId: string): Consult[] =>
    [...engine.consults.values()].filter(
      (consult) =>
        consult.leadSessionId === leadSessionId &&
        (consult.status === 'running' || consult.status === 'asking')
    )
  const isWorking = (leadSessionId: string): boolean =>
    debates.running(leadSessionId) !== null || open(leadSessionId).length > 0
  return {
    isWorking,
    isClear: (leadSessionId) => !isWorking(leadSessionId),
    clear: async (leadSessionId) => {
      const stopping = open(leadSessionId)
      await cancelInFlight(leadSessionId)
      const ended = await Promise.all(
        stopping.map((consult) => waitForConsultEnvelope(consult, SETTLE_MS, engine.ports.now))
      )
      return ended.every(({ status }) => status !== 'pending')
    },
    carryBudget: async (leadSessionId, { sessionId, messageId }) => {
      const { items } = (await engine.writer.journal(leadSessionId)).snapshot()
      const used = engine.budget.used(leadSessionId, newestOwnerMessageId(items))
      // a chat that could not be made is made again under the same ids
      engine.budget.forget(sessionId)
      engine.budget.forceCharge(sessionId, agentJournalSubmissionKey(messageId), used)
    }
  }
}
