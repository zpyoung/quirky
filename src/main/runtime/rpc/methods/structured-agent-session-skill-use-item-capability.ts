// A client that predates the `skill-use` item would draw the unknown kind as nothing or as raw
// text, so the host publishes a status row in its place at the RPC boundary only. The journal and
// every in-process reader keep the canonical body.

import type { AgentJournalRenderItem } from '../../../../shared/agent-session-journal-types'
import { skillUseItemDowngradeText } from '../../../../shared/agent-session-skill-use-item'
import { AGENT_SESSION_SKILL_USE_ITEM_CAPABILITY } from '../../../../shared/native-chat-shared-skills'
import type {
  AgentSessionHistoryPage,
  AgentSessionHistoryResult,
  AgentSessionSubscribeEvent
} from '../../../../shared/agent-session-wire'
import type { RpcContext } from '../core'

type SkillUseItemReader = Pick<RpcContext, 'clientKind' | 'clientCapabilities'>

function readsSkillUseItems(ctx: SkillUseItemReader): boolean {
  // An in-process caller is this build; only a negotiated client can predate the item.
  return (
    ctx.clientKind === undefined ||
    ctx.clientCapabilities?.includes(AGENT_SESSION_SKILL_USE_ITEM_CAPABILITY) === true
  )
}

function downgraded(item: AgentJournalRenderItem): AgentJournalRenderItem {
  const { body } = item
  return body.kind === 'skill-use'
    ? {
        ...item,
        body: {
          kind: 'status',
          text: skillUseItemDowngradeText(body),
          tone: 'muted'
        }
      }
    : item
}

function projectItems(items: AgentJournalRenderItem[]): AgentJournalRenderItem[] {
  return items.some((item) => item.body.kind === 'skill-use') ? items.map(downgraded) : items
}

function projectPage(page: AgentSessionHistoryPage): AgentSessionHistoryPage {
  const items = projectItems(page.items)
  return items === page.items ? page : { ...page, items }
}

export function projectSkillUseItemHistory(
  ctx: SkillUseItemReader,
  result: AgentSessionHistoryResult
): AgentSessionHistoryResult {
  if (readsSkillUseItems(ctx)) {
    return result
  }
  const page = projectPage(result.page)
  return page === result.page ? result : { ...result, page }
}

export function projectSkillUseItemEvent(
  ctx: SkillUseItemReader,
  event: AgentSessionSubscribeEvent
): AgentSessionSubscribeEvent {
  if (readsSkillUseItems(ctx)) {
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
export function projectSkillUseItem(
  ctx: SkillUseItemReader,
  item: AgentJournalRenderItem | null
): AgentJournalRenderItem | null {
  return item === null || readsSkillUseItems(ctx) ? item : downgraded(item)
}
