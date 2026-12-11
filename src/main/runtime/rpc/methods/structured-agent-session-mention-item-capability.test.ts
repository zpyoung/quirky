import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session-journal-types'
import { AGENT_SESSION_MENTION_ITEM_CAPABILITY } from '../../../../shared/agent-session-mention-item'
import type {
  AgentSessionHistoryPage,
  AgentSessionSubscribeEvent
} from '../../../../shared/agent-session-wire'
import {
  projectMentionItem,
  projectMentionItemEvent,
  projectMentionItemHistory
} from './structured-agent-session-mention-item-capability'

const mention: AgentJournalRenderItem = {
  itemId: 'mention',
  sequence: 1,
  revision: 2,
  observedAt: 25,
  body: {
    kind: 'mention',
    direction: 'outgoing',
    pingId: 'ping_abcdefgh',
    origin: 'user',
    peer: { handle: 'neon', sessionId: 'chat-2', terminalHandle: null, agent: null, name: null },
    text: 'Check the cache settings.',
    hop: 1,
    delivery: 'queued'
  }
}
const status: AgentJournalRenderItem = {
  ...mention,
  body: { kind: 'status', text: 'To @neon: Check the cache settings.' }
}
const cursor = { epoch: 'epoch', sequence: 1 }
const page: AgentSessionHistoryPage = {
  sessionId: 'chat-1',
  epoch: cursor.epoch,
  direction: 'tail',
  items: [mention],
  removedItemIds: [],
  submissions: [],
  window: { oldest: cursor, newest: cursor, nextCursor: cursor },
  hasOlder: false,
  hasNewer: false
}
const batch = { cursor, items: [mention], removedItemIds: [], submissions: [] }
const legacy = { clientKind: 'mobile', clientCapabilities: [] } as const

const events = [
  { type: 'snapshot', sessionId: page.sessionId, page, fence: 1 },
  { type: 'batch', sessionId: page.sessionId, batch },
  { type: 'reset', sessionId: page.sessionId, page, fence: 1, reset: 'epoch_changed' }
] satisfies AgentSessionSubscribeEvent[]

describe('mention items at the RPC boundary', () => {
  it('reads a stable status row from history, live events and item reads on older clients', () => {
    expect(projectMentionItem(legacy, mention)).toEqual(status)
    expect(projectMentionItemHistory(legacy, { ok: true, page }).page.items).toEqual([status])
    for (const event of events) {
      const result = projectMentionItemEvent(legacy, event)
      const items =
        result.type === 'batch' ? result.batch.items : 'page' in result && result.page.items
      expect(items, event.type).toEqual([status])
    }
  })

  it.each([
    {},
    { clientKind: 'mobile', clientCapabilities: [AGENT_SESSION_MENTION_ITEM_CAPABILITY] } as const
  ])('keeps the canonical mention for %j', (context) => {
    expect(projectMentionItem(context, mention)?.body).toEqual(mention.body)
    expect(projectMentionItemHistory(context, { ok: true, page }).page.items).toEqual([mention])
    for (const event of events) {
      expect(projectMentionItemEvent(context, event)).toEqual(event)
    }
  })
})
