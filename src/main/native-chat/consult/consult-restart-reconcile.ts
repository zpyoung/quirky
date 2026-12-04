// What a restart leaves of consults in lead chats: cards whose peer turn no process watches any more,
// and budget questions no consult waits on. Both are settled so the chat shows no work in flight.

import type { AgentJournalRenderItem } from '../../../shared/agent-session-journal-types'
import { budgetQuestionConsultId } from './consult-budget'
import type { ConsultEngine } from './consult-runs'

const RESTARTED_DETAIL = 'Quirky restarted.'

/** Settles every running card and pending budget question in the chats that have peers, except
 *  those of consults this process started. Never throws: a lead it cannot open is logged. */
export async function settleConsultsAfterRestart(engine: ConsultEngine): Promise<void> {
  const { store, logger } = engine.ports
  const leads = new Set(
    store.listRecords().flatMap((record) => (record.peerOf ? [record.peerOf.leadSessionId] : []))
  )
  for (const leadSessionId of leads) {
    if (!store.getRecord(leadSessionId)) {
      continue
    }
    try {
      const journal = await engine.writer.journal(leadSessionId)
      for (const item of journal.snapshot().items) {
        await settleItem(engine, leadSessionId, item)
      }
    } catch (error) {
      logger.warn('consults in a chat could not be settled after a restart', {
        scope: 'consult',
        sessionId: leadSessionId,
        error
      })
    }
  }
}

async function settleItem(
  engine: ConsultEngine,
  leadSessionId: string,
  { itemId, body }: AgentJournalRenderItem
): Promise<void> {
  const now = engine.ports.now()
  if (
    body.kind === 'peer-card' &&
    body.state === 'running' &&
    !engine.consults.has(body.consultId)
  ) {
    await engine.writer.revise(leadSessionId, itemId, {
      ...body,
      state: 'failed',
      activity: null,
      failure: { reason: 'crashed', detail: RESTARTED_DETAIL, resetsAt: null },
      finishedAt: now
    })
    return
  }
  const askedFor = budgetQuestionConsultId(itemId)
  if (
    body.kind === 'question' &&
    body.resolution.state === 'pending' &&
    askedFor !== null &&
    !engine.consults.has(askedFor)
  ) {
    await engine.writer.revise(leadSessionId, itemId, {
      ...body,
      resolution: { state: 'cancelled', selectedOptionId: null, resolvedBy: null, resolvedAt: now }
    })
  }
}
