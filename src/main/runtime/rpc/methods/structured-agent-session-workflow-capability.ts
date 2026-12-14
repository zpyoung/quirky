// A client that predates `CHAT_WORKFLOW_CAPABILITY` would draw a `workflow-step` or
// `workflow-state` item as nothing or as raw text, and could not answer the step. The host
// publishes a status row in their place at the RPC boundary only. The journal and every in-process
// reader keep the canonical body.

import { CHAT_WORKFLOW_CAPABILITY } from '../../../../shared/plugins/chat-workflow'
import { isWorkflowItemKind } from '../../../../shared/plugins/workflow-journal'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session-journal-types'
import type {
  AgentSessionHistoryPage,
  AgentSessionHistoryResult,
  AgentSessionSubscribeEvent
} from '../../../../shared/agent-session-wire'
import type { RpcContext } from '../core'

type WorkflowItemReader = Pick<RpcContext, 'clientKind' | 'clientCapabilities'>

function readsWorkflowItems(ctx: WorkflowItemReader): boolean {
  // An in-process caller is this build; only a negotiated client can predate the items.
  return (
    ctx.clientKind === undefined ||
    ctx.clientCapabilities?.includes(CHAT_WORKFLOW_CAPABILITY) === true
  )
}

function placeholder(item: AgentJournalRenderItem): AgentJournalRenderItem {
  return {
    ...item,
    body: { kind: 'status', text: 'Workflow in progress. Update the app to answer it.' }
  }
}

function projectItems(items: AgentJournalRenderItem[]): AgentJournalRenderItem[] {
  if (!items.some((item) => isWorkflowItemKind(item.body.kind))) {
    return items
  }
  return items.map((item) => (isWorkflowItemKind(item.body.kind) ? placeholder(item) : item))
}

function projectPage(page: AgentSessionHistoryPage): AgentSessionHistoryPage {
  const items = projectItems(page.items)
  return items === page.items ? page : { ...page, items }
}

export function projectWorkflowItemHistory(
  ctx: WorkflowItemReader,
  result: AgentSessionHistoryResult
): AgentSessionHistoryResult {
  if (readsWorkflowItems(ctx)) {
    return result
  }
  const page = projectPage(result.page)
  return page === result.page ? result : { ...result, page }
}

export function projectWorkflowItemEvent(
  ctx: WorkflowItemReader,
  event: AgentSessionSubscribeEvent
): AgentSessionSubscribeEvent {
  if (readsWorkflowItems(ctx)) {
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
export function projectWorkflowItem(
  ctx: WorkflowItemReader,
  item: AgentJournalRenderItem | null
): AgentJournalRenderItem | null {
  if (item === null || readsWorkflowItems(ctx) || !isWorkflowItemKind(item.body.kind)) {
    return item
  }
  return placeholder(item)
}
