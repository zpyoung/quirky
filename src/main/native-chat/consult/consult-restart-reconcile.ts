// What a restart leaves of consults in lead chats: cards whose peer turn no process watches any more,
// budget questions no consult waits on, and debates no process drives. All are settled so the chat
// shows no work in flight.

import type { AgentJournalRenderItem } from '../../../shared/agent-session-journal-types'
import { agentJournalItemKey } from '../../../shared/agent-session-journal-item-key'
import { debateRoundIdentity } from '../../../shared/consult/consult-journal-items'
import { isDelegatedPeerKey } from '../../../shared/delegation/delegated-task'
import { budgetQuestionConsultId } from './consult-budget'
import type { ConsultEngine } from './consult-runs'

const RESTARTED_DETAIL = 'Quirky restarted.'

/** Settles every running card and pending budget question in the chats that have peers, and every
 *  debate no process drives any more, except those this process started. Never throws: a lead it
 *  cannot open is logged. A budget question in a chat with no peer yet is settled when answered. */
export async function settleConsultsAfterRestart(
  engine: ConsultEngine,
  isDebateDriven: (leadSessionId: string) => boolean = () => false
): Promise<void> {
  const { store, logger } = engine.ports
  const records = store.listRecords()
  const leads = new Set([
    ...records.flatMap((record) => (record.peerOf ? [record.peerOf.leadSessionId] : [])),
    ...records.flatMap((record) => (record.debate ? [record.sessionId] : []))
  ])
  for (const leadSessionId of leads) {
    if (!store.getRecord(leadSessionId)) {
      continue
    }
    try {
      await settleDebate(engine, leadSessionId, isDebateDriven)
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

async function settleDebate(
  engine: ConsultEngine,
  leadSessionId: string,
  isDebateDriven: (leadSessionId: string) => boolean
): Promise<void> {
  const debate = engine.ports.store.getRecord(leadSessionId)?.debate
  if (!debate || isDebateDriven(leadSessionId)) {
    return
  }
  const roundItemId = agentJournalItemKey(debateRoundIdentity(debate.debateId, debate.round))
  const round = await engine.writer.readItem(leadSessionId, roundItemId)
  if (round?.body.kind === 'debate-round') {
    await engine.writer.revise(leadSessionId, roundItemId, { ...round.body, state: 'stopped' })
  }
  await engine.ports.store.updateDebate(leadSessionId, undefined)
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
    const { peerKey, ...card } = body
    await engine.writer.revise(leadSessionId, itemId, {
      ...card,
      // a delegated task is never run again, so its card names nothing to retry
      ...(peerKey === undefined || isDelegatedPeerKey(peerKey) ? {} : { peerKey }),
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
