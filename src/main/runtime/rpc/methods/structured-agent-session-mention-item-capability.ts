// A client that predates the `mention` item would draw the unknown kind as nothing or as raw
// text, so the host publishes a status row in its place at the RPC boundary only. The journal and
// every in-process reader keep the canonical body.

import type { AgentJournalRenderItem } from '../../../../shared/agent-session-journal-types'
import {
  AGENT_SESSION_MENTION_ITEM_CAPABILITY,
  mentionItemDowngradeText
} from '../../../../shared/agent-session-mention-item'
import type {
  AgentSessionHistoryPage,
  AgentSessionHistoryResult,
  AgentSessionSubscribeEvent
} from '../../../../shared/agent-session-wire'
import type { RpcContext } from '../core'

type MentionItemReader = Pick<RpcContext, 'clientKind' | 'clientCapabilities'>

function readsMentionItems(ctx: MentionItemReader): boolean {
  // An in-process caller is this build; only a negotiated client can predate the item.
  return (
    ctx.clientKind === undefined ||
    ctx.clientCapabilities?.includes(AGENT_SESSION_MENTION_ITEM_CAPABILITY) === true
  )
}

function downgraded(item: AgentJournalRenderItem): AgentJournalRenderItem {
  const { body } = item
  return body.kind === 'mention'
    ? {
        ...item,
        body: { kind: 'status', text: mentionItemDowngradeText(body) }
      }
    : item
}

function projectItems(items: AgentJournalRenderItem[]): AgentJournalRenderItem[] {
  return items.some((item) => item.body.kind === 'mention') ? items.map(downgraded) : items
}

function projectPage(page: AgentSessionHistoryPage): AgentSessionHistoryPage {
  const items = projectItems(page.items)
  return items === page.items ? page : { ...page, items }
}

export function projectMentionItemHistory(
  ctx: MentionItemReader,
  result: AgentSessionHistoryResult
): AgentSessionHistoryResult {
  if (readsMentionItems(ctx)) {
    return result
  }
  const page = projectPage(result.page)
  return page === result.page ? result : { ...result, page }
}

export function projectMentionItemEvent(
  ctx: MentionItemReader,
  event: AgentSessionSubscribeEvent
): AgentSessionSubscribeEvent {
  if (readsMentionItems(ctx)) {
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
export function projectMentionItem(
  ctx: MentionItemReader,
  item: AgentJournalRenderItem | null
): AgentJournalRenderItem | null {
  return item === null || readsMentionItems(ctx) ? item : downgraded(item)
}
