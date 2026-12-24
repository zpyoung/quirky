import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from './agent-session-journal-types'
import type { AgentSessionHistoryPage } from './agent-session-wire'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  reduceStructuredAgentSession
} from './structured-agent-session-reducer'

const clear: AgentJournalRenderItem = {
  itemId: 'clear',
  revision: 1,
  sequence: 20,
  observedAt: 20,
  body: {
    kind: 'status',
    text: 'Context cleared',
    contextClear: { operationId: 'refresh', afterFence: 1, clearedAt: 20 }
  }
}
function page(items: AgentJournalRenderItem[], hasOlder: boolean): AgentSessionHistoryPage {
  return {
    sessionId: 'avatar',
    epoch: 'epoch',
    direction: 'tail',
    items,
    removedItemIds: [],
    submissions: [],
    hasOlder,
    hasNewer: false,
    window: {
      oldest: { epoch: 'epoch', sequence: items[0]?.sequence ?? 0 },
      newest: { epoch: 'epoch', sequence: items.at(-1)?.sequence ?? 0 },
      nextCursor: { epoch: 'epoch', sequence: items[0]?.sequence ?? 0 }
    },
    liveCursor: { epoch: 'epoch', sequence: 30 }
  }
}

describe('context history retention', () => {
  it('keeps the default clear floor for phone readers and lets a desktop reader retain journal paging', () => {
    const action = { type: 'history-page', page: page([clear], true) } as const
    expect(reduceStructuredAgentSession(EMPTY_STRUCTURED_AGENT_SESSION, action, 100).hasOlder).toBe(
      false
    )
    const retained = reduceStructuredAgentSession(EMPTY_STRUCTURED_AGENT_SESSION, action, 100, true)
    expect(retained.hasOlder).toBe(true)
    const live = reduceStructuredAgentSession(
      retained,
      {
        type: 'event',
        event: {
          type: 'batch',
          sessionId: 'avatar',
          batch: {
            cursor: { epoch: 'epoch', sequence: 31 },
            items: [],
            removedItemIds: [],
            submissions: []
          }
        }
      },
      101,
      true
    )
    expect(live.hasOlder).toBe(true)
    const older: AgentJournalRenderItem = {
      itemId: 'earlier-answer',
      revision: 1,
      sequence: 1,
      observedAt: 1,
      body: {
        kind: 'message',
        role: 'assistant',
        blocks: [{ type: 'text', text: 'The full answer' }]
      }
    }
    const restored = reduceStructuredAgentSession(
      live,
      {
        type: 'older-page',
        requestedCursor: { epoch: 'epoch', sequence: 20 },
        page: { ...page([older], false), direction: 'before' }
      },
      102,
      true
    )
    expect(restored.items).toEqual([older, clear])
    expect(restored.hasOlder).toBe(false)
  })

  it('preserves the host paging claim through a reconnect snapshot', () => {
    const state = reduceStructuredAgentSession(
      EMPTY_STRUCTURED_AGENT_SESSION,
      {
        type: 'event',
        event: { type: 'snapshot', sessionId: 'avatar', fence: 2, page: page([clear], true) }
      },
      100,
      true
    )
    expect(state.hasOlder).toBe(true)
  })
})
