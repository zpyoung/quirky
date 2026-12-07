// A client that predates the `peer-card`, `debate-round` and `open-point` items would draw them as
// nothing, so the host publishes a status row in their place at the RPC boundary only. The journal
// and every in-process reader keep the canonical body. Never sets the status fields that carry
// meaning (`contextClear`, `turnLifecycle`, `providerFrame`, `threadGoal`).

import { AGENT_SESSION_CONSULT_ITEMS_CAPABILITY } from '../../../../shared/consult/consult-capability'
import {
  consultItemDowngradeText,
  isConsultItemKind
} from '../../../../shared/consult/consult-journal-items'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session-journal-types'
import type {
  AgentSessionHistoryPage,
  AgentSessionHistoryResult,
  AgentSessionSubscribeEvent
} from '../../../../shared/agent-session-wire'
import type { RpcContext } from '../core'

type ConsultItemReader = Pick<RpcContext, 'clientKind' | 'clientCapabilities'>

function readsConsultItems(ctx: ConsultItemReader): boolean {
  // An in-process caller is this build; only a negotiated client can predate the items.
  return (
    ctx.clientKind === undefined ||
    ctx.clientCapabilities?.includes(AGENT_SESSION_CONSULT_ITEMS_CAPABILITY) === true
  )
}

function downgraded(item: AgentJournalRenderItem): AgentJournalRenderItem {
  const { body } = item
  return body.kind === 'peer-card' || body.kind === 'debate-round' || body.kind === 'open-point'
    ? { ...item, body: { kind: 'status', text: consultItemDowngradeText(body), tone: 'muted' } }
    : item
}

function projectItems(items: AgentJournalRenderItem[]): AgentJournalRenderItem[] {
  return items.some((item) => isConsultItemKind(item.body.kind)) ? items.map(downgraded) : items
}

function projectPage(page: AgentSessionHistoryPage): AgentSessionHistoryPage {
  const items = projectItems(page.items)
  return items === page.items ? page : { ...page, items }
}

export function projectConsultItemHistory(
  ctx: ConsultItemReader,
  result: AgentSessionHistoryResult
): AgentSessionHistoryResult {
  if (readsConsultItems(ctx)) {
    return result
  }
  const page = projectPage(result.page)
  return page === result.page ? result : { ...result, page }
}

export function projectConsultItemEvent(
  ctx: ConsultItemReader,
  event: AgentSessionSubscribeEvent
): AgentSessionSubscribeEvent {
  if (readsConsultItems(ctx)) {
    return event
  }
  if (event.type === 'batch') {
    const items = projectItems(event.batch.items)
    return items === event.batch.items ? event : { ...event, batch: { ...event.batch, items } }
  }
  if (event.type === 'snapshot' || event.type === 'reset') {
    const page = projectPage(event.page)
    return page === event.page ? event : { ...event, page }
  }
  return event
}

/** `agentSession.item`'s reply; null (no such item) passes through. */
export function projectConsultItem(
  ctx: ConsultItemReader,
  item: AgentJournalRenderItem | null
): AgentJournalRenderItem | null {
  return item === null || readsConsultItems(ctx) ? item : downgraded(item)
}
