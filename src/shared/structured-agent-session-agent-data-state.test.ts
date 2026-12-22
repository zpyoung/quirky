import { describe, expect, it } from 'vitest'
import type { AgentDataValue } from './agent-session-agent-data'
import type { AgentSessionHistoryPage, AgentSessionSubscribeEvent } from './agent-session-wire'
import { createStructuredAgentSessionEventCoalescer } from './structured-agent-session-coalescer'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  reduceStructuredAgentSession,
  type StructuredAgentSessionState
} from './structured-agent-session-reducer'

function value(key: string, head: string, updatedAt = 1): AgentDataValue {
  return {
    key,
    format: 'text',
    payload: { head, byteLength: head.length, digest: head, truncated: false },
    updatedAt
  }
}

const cursor = { epoch: 'e', sequence: 4 }

function page(extra: Partial<AgentSessionHistoryPage> = {}): AgentSessionHistoryPage {
  return {
    sessionId: 's',
    epoch: 'e',
    direction: 'tail',
    items: [],
    removedItemIds: [],
    submissions: [],
    window: { oldest: null, newest: null, nextCursor: cursor },
    hasOlder: false,
    hasNewer: false,
    ...extra
  }
}

function batch(
  extra: Partial<Extract<AgentSessionSubscribeEvent, { type: 'batch' }>>
): Extract<AgentSessionSubscribeEvent, { type: 'batch' }> {
  return {
    type: 'batch',
    sessionId: 's',
    batch: { cursor, items: [], removedItemIds: [], submissions: [] },
    ...extra
  }
}

function heads(state: StructuredAgentSessionState) {
  return state.agentData?.map(({ key, payload }) => [key, payload.head])
}

const hydrated = reduceStructuredAgentSession(EMPTY_STRUCTURED_AGENT_SESSION, {
  type: 'history-page',
  page: page({ agentData: [value('todo', '1 of 5'), value('mode', 'plan')] })
})

describe('agent data in the session state', () => {
  it('takes the values beside a page and beside a first frame', () => {
    expect(heads(hydrated)).toEqual([
      ['todo', '1 of 5'],
      ['mode', 'plan']
    ])

    const framed = reduceStructuredAgentSession(EMPTY_STRUCTURED_AGENT_SESSION, {
      type: 'event',
      event: {
        type: 'snapshot',
        sessionId: 's',
        fence: 1,
        page: page(),
        agentData: [value('todo', '2 of 5')]
      }
    })
    expect(heads(framed)).toEqual([['todo', '2 of 5']])

    const reset = reduceStructuredAgentSession(framed, {
      type: 'event',
      event: {
        type: 'reset',
        sessionId: 's',
        fence: 1,
        reset: 'epoch_changed',
        page: page({ agentData: [value('todo', '3 of 5')] })
      }
    })
    expect(heads(reset)).toEqual([['todo', '3 of 5']])
  })

  it('applies changes, keeping the values that did not move', () => {
    const next = reduceStructuredAgentSession(hydrated, {
      type: 'event',
      event: batch({
        agentDataChange: { set: [value('todo', '2 of 5', 2), value('new', 'x')], removed: [] }
      })
    })
    expect(heads(next)).toEqual([
      ['todo', '2 of 5'],
      ['mode', 'plan'],
      ['new', 'x']
    ])
    expect(next.agentData?.[1]).toBe(hydrated.agentData?.[1])

    const removed = reduceStructuredAgentSession(next, {
      type: 'event',
      event: batch({ agentDataChange: { set: [], removed: ['mode', 'new'] } })
    })
    expect(heads(removed)).toEqual([['todo', '2 of 5']])
  })

  it('keeps the list through frames that carry nothing new', () => {
    const quiet = reduceStructuredAgentSession(hydrated, { type: 'event', event: batch({}) })
    expect(quiet.agentData).toBe(hydrated.agentData)

    const repeated = reduceStructuredAgentSession(quiet, {
      type: 'event',
      opensSubscription: true,
      event: batch({ agentData: [value('todo', '1 of 5'), value('mode', 'plan')] })
    })
    expect(repeated.agentData).toBe(hydrated.agentData)
  })

  it('replaces the list with what a resumed subscription states', () => {
    const resumed = reduceStructuredAgentSession(hydrated, {
      type: 'event',
      opensSubscription: true,
      event: batch({ agentData: [value('mode', 'build')] })
    })
    expect(heads(resumed)).toEqual([['mode', 'build']])
  })

  it('applies a data frame at once instead of holding it with streamed text', () => {
    const emitted: AgentSessionSubscribeEvent[] = []
    const coalescer = createStructuredAgentSessionEventCoalescer((event) => emitted.push(event))

    coalescer.push(batch({ agentDataChange: { set: [value('todo', 'x')], removed: [] } }))
    coalescer.push(batch({ agentData: [] }))

    expect(emitted).toHaveLength(2)
    coalescer.dispose()
  })
})
