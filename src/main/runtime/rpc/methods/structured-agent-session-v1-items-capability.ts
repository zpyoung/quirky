// Transitional: remove once no supported release lacks AGENT_SESSION_V1_CHAT_ITEMS_CAPABILITY.
//
// A client that predates the plan, turn-changes, mode, fork, visual and test-result items would
// draw the unknown kind as nothing or as raw text, so the host publishes a status row in its place
// at the RPC boundary only. The journal and every in-process reader keep the canonical body.

import { isV1ChatItemKind } from '../../../../shared/agent-session-journal-v1-items'
import {
  AGENT_SESSION_REVIEW_CARDS_CAPABILITY,
  isChatReviewPresentation
} from '../../../../shared/native-chat-review'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session-journal-types'
import type {
  AgentSessionHistoryPage,
  AgentSessionHistoryResult,
  AgentSessionSubscribeEvent
} from '../../../../shared/agent-session-wire'
import { AGENT_SESSION_V1_CHAT_ITEMS_CAPABILITY } from '../../../../shared/protocol-version'
import { readStoredViewInteraction } from '../../../../shared/view-spec/view-interaction-record'
import type { RpcContext } from '../core'
import {
  needsViewSummaries,
  summarizedViewItem
} from './structured-agent-session-view-controls-capability'
import {
  projectWorkflowItem,
  projectWorkflowItemEvent,
  projectWorkflowItemHistory
} from './structured-agent-session-workflow-capability'

type V1ItemReader = Pick<RpcContext, 'clientKind' | 'clientCapabilities'>

function readsV1Items(ctx: V1ItemReader): boolean {
  // An in-process caller is this build; only a negotiated client can predate the items.
  return (
    ctx.clientKind === undefined ||
    ctx.clientCapabilities?.includes(AGENT_SESSION_V1_CHAT_ITEMS_CAPABILITY) === true
  )
}

const UPDATE_THE_APP = 'Update the app to see this.'

function placeholder(item: AgentJournalRenderItem): AgentJournalRenderItem {
  // A decision must stay readable on a client that can only answer it in an ordinary message.
  const decision =
    item.body.kind === 'visual' ? readStoredViewInteraction(item.body.interaction)?.text : undefined
  return {
    ...item,
    body: {
      kind: 'status',
      text: decision ? `${decision}\n${UPDATE_THE_APP}` : UPDATE_THE_APP,
      tone: 'muted'
    }
  }
}

function needsPlaceholder(ctx: V1ItemReader, { body }: AgentJournalRenderItem): boolean {
  if (isV1ChatItemKind(body.kind)) {
    return !readsV1Items(ctx)
  }
  return (
    ctx.clientKind !== undefined &&
    body.kind === 'status' &&
    isChatReviewPresentation(body.presentation) &&
    ctx.clientCapabilities?.includes(AGENT_SESSION_REVIEW_CARDS_CAPABILITY) !== true
  )
}

function projectItems(
  ctx: V1ItemReader,
  items: AgentJournalRenderItem[]
): AgentJournalRenderItem[] {
  const readable = placeholdUnreadItems(ctx, items)
  if (!needsViewSummaries(ctx)) {
    return readable
  }
  const summarized = readable.map(summarizedViewItem)
  return summarized.some((item, index) => item !== readable[index]) ? summarized : readable
}

function placeholdUnreadItems(
  ctx: V1ItemReader,
  items: AgentJournalRenderItem[]
): AgentJournalRenderItem[] {
  if (
    ctx.clientKind === undefined ||
    (readsV1Items(ctx) && ctx.clientCapabilities?.includes(AGENT_SESSION_REVIEW_CARDS_CAPABILITY))
  ) {
    return items
  }
  const first = items.findIndex((item) => needsPlaceholder(ctx, item))
  if (first === -1) {
    return items
  }
  const projected = items.slice()
  for (let index = first; index < items.length; index++) {
    if (index === first || needsPlaceholder(ctx, items[index])) {
      projected[index] = placeholder(items[index])
    }
  }
  return projected
}

function projectPage(ctx: V1ItemReader, page: AgentSessionHistoryPage): AgentSessionHistoryPage {
  const items = projectItems(ctx, page.items)
  return items === page.items ? page : { ...page, items }
}

function v1History(
  ctx: V1ItemReader,
  result: AgentSessionHistoryResult
): AgentSessionHistoryResult {
  const page = projectPage(ctx, result.page)
  return page === result.page ? result : { ...result, page }
}

function v1Event(ctx: V1ItemReader, event: AgentSessionSubscribeEvent): AgentSessionSubscribeEvent {
  if (event.type === 'batch') {
    const items = projectItems(ctx, event.batch.items)
    return items === event.batch.items ? event : { ...event, batch: { ...event.batch, items } }
  }
  if (event.type === 'snapshot' || event.type === 'reset') {
    const page = projectPage(ctx, event.page)
    return page === event.page ? event : { ...event, page }
  }
  return event
}

/** Each downgrade answers for its own kinds, so the workflow one is chained here, where the
 *  three boundaries already apply this one. */
export function projectV1ItemHistory(
  ctx: V1ItemReader,
  result: AgentSessionHistoryResult
): AgentSessionHistoryResult {
  return projectWorkflowItemHistory(ctx, v1History(ctx, result))
}

export function projectV1ItemEvent(
  ctx: V1ItemReader,
  event: AgentSessionSubscribeEvent
): AgentSessionSubscribeEvent {
  return projectWorkflowItemEvent(ctx, v1Event(ctx, event))
}

/** `agentSession.item`'s reply; null (no such item) passes through. */
export function projectV1Item(
  ctx: V1ItemReader,
  item: AgentJournalRenderItem | null
): AgentJournalRenderItem | null {
  if (item === null || !needsPlaceholder(ctx, item)) {
    return projectWorkflowItem(
      ctx,
      item && needsViewSummaries(ctx) ? summarizedViewItem(item) : item
    )
  }
  return placeholder(item)
}
