// A client that predates the `switch` item would draw the unknown kind as nothing or as raw text, so
// the host publishes a status row in its place at the RPC boundary only. The journal and every
// in-process reader keep the canonical body. Never sets the status fields that carry meaning
// (`contextClear`, `turnLifecycle`, `providerFrame`, `threadGoal`).

import type { AgentJournalRenderItem } from '../../../../shared/agent-session-journal-types'
import { AGENT_SESSION_SWITCH_ITEM_CAPABILITY } from '../../../../shared/agent-session-runtime-capabilities'
import {
  switchItemAgentLabel,
  switchItemDowngradeText
} from '../../../../shared/agent-session-switch-item'
import type {
  AgentSessionHistoryPage,
  AgentSessionHistoryResult,
  AgentSessionSubscribeEvent
} from '../../../../shared/agent-session-wire'
import type { RpcContext } from '../core'

type SwitchItemReader = Pick<RpcContext, 'clientKind' | 'clientCapabilities'>

function readsSwitchItems(ctx: SwitchItemReader): boolean {
  // An in-process caller is this build; only a negotiated client can predate the item.
  return (
    ctx.clientKind === undefined ||
    ctx.clientCapabilities?.includes(AGENT_SESSION_SWITCH_ITEM_CAPABILITY) === true
  )
}

function downgraded(item: AgentJournalRenderItem): AgentJournalRenderItem {
  const { body } = item
  return body.kind === 'switch'
    ? {
        ...item,
        body: {
          kind: 'status',
          text: switchItemDowngradeText(body, switchItemAgentLabel),
          tone: 'muted'
        }
      }
    : item
}

function projectItems(items: AgentJournalRenderItem[]): AgentJournalRenderItem[] {
  return items.some((item) => item.body.kind === 'switch') ? items.map(downgraded) : items
}

function projectPage(page: AgentSessionHistoryPage): AgentSessionHistoryPage {
  const items = projectItems(page.items)
  return items === page.items ? page : { ...page, items }
}

export function projectSwitchItemHistory(
  ctx: SwitchItemReader,
  result: AgentSessionHistoryResult
): AgentSessionHistoryResult {
  if (readsSwitchItems(ctx)) {
    return result
  }
  const page = projectPage(result.page)
  return page === result.page ? result : { ...result, page }
}

export function projectSwitchItemEvent(
  ctx: SwitchItemReader,
  event: AgentSessionSubscribeEvent
): AgentSessionSubscribeEvent {
  if (readsSwitchItems(ctx)) {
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
export function projectSwitchItem(
  ctx: SwitchItemReader,
  item: AgentJournalRenderItem | null
): AgentJournalRenderItem | null {
  return item === null || readsSwitchItems(ctx) ? item : downgraded(item)
}
