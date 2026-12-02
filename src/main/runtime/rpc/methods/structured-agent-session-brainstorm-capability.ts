// A client that predates `AGENT_SESSION_BRAINSTORM_CAPABILITY` would draw a `brainstorm-step` or
// `brainstorm-state` item as nothing or as raw text, and could not answer the step. The host
// publishes a status row in their place at the RPC boundary only. The journal and every in-process
// reader keep the canonical body.

import { AGENT_SESSION_BRAINSTORM_CAPABILITY } from '../../../../shared/agent-session-brainstorm/brainstorm-capability'
import { isBrainstormItemKind } from '../../../../shared/agent-session-brainstorm/brainstorm-journal-items'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session-journal-types'
import type {
  AgentSessionHistoryPage,
  AgentSessionHistoryResult,
  AgentSessionSubscribeEvent
} from '../../../../shared/agent-session-wire'
import type { RpcContext } from '../core'

type BrainstormItemReader = Pick<RpcContext, 'clientKind' | 'clientCapabilities'>

function readsBrainstormItems(ctx: BrainstormItemReader): boolean {
  // An in-process caller is this build; only a negotiated client can predate the items.
  return (
    ctx.clientKind === undefined ||
    ctx.clientCapabilities?.includes(AGENT_SESSION_BRAINSTORM_CAPABILITY) === true
  )
}

function placeholder(item: AgentJournalRenderItem): AgentJournalRenderItem {
  return {
    ...item,
    body: { kind: 'status', text: 'Brainstorm in progress. Update the app to answer it.' }
  }
}

function projectItems(items: AgentJournalRenderItem[]): AgentJournalRenderItem[] {
  if (!items.some((item) => isBrainstormItemKind(item.body.kind))) {
    return items
  }
  return items.map((item) => (isBrainstormItemKind(item.body.kind) ? placeholder(item) : item))
}

function projectPage(page: AgentSessionHistoryPage): AgentSessionHistoryPage {
  const items = projectItems(page.items)
  return items === page.items ? page : { ...page, items }
}

export function projectBrainstormItemHistory(
  ctx: BrainstormItemReader,
  result: AgentSessionHistoryResult
): AgentSessionHistoryResult {
  if (readsBrainstormItems(ctx)) {
    return result
  }
  const page = projectPage(result.page)
  return page === result.page ? result : { ...result, page }
}

export function projectBrainstormItemEvent(
  ctx: BrainstormItemReader,
  event: AgentSessionSubscribeEvent
): AgentSessionSubscribeEvent {
  if (readsBrainstormItems(ctx)) {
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
export function projectBrainstormItem(
  ctx: BrainstormItemReader,
  item: AgentJournalRenderItem | null
): AgentJournalRenderItem | null {
  if (item === null || readsBrainstormItems(ctx) || !isBrainstormItemKind(item.body.kind)) {
    return item
  }
  return placeholder(item)
}
