import { describe, expect, it } from 'vitest'
import {
  AGENT_DATA_SESSION_KEY_LIMIT,
  AGENT_DATA_SESSION_MAX_BYTES,
  AGENT_DATA_VALUE_MAX_BYTES,
  type AgentDataValue
} from './agent-session-agent-data'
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

/** A frame as a host this build cannot trust might send it: parsed JSON, checked by no one. */
function sent(fields: string): Extract<AgentSessionSubscribeEvent, { type: 'batch' }> {
  return { ...batch({}), ...JSON.parse(fields) }
}

function after(
  state: StructuredAgentSessionState,
  event: Extract<AgentSessionSubscribeEvent, { type: 'batch' }>
): StructuredAgentSessionState {
  return reduceStructuredAgentSession(state, { type: 'event', event })
}

const change = (set: AgentDataValue[], removed: string[] = []) =>
  batch({ agentDataChange: { set, removed } })

describe('agent data from a host that cannot be trusted', () => {
  const good = value('new', 'x')
  const malformed = [
    null,
    'todo',
    {},
    { ...good, key: '' },
    { ...good, key: 'k'.repeat(129) },
    { ...good, payload: null },
    { ...good, payload: { head: 1 } },
    { ...good, updatedAt: 'now' },
    { ...good, format: 'newer' }
  ]

  it('leaves out a malformed value and takes the rest of the page', () => {
    const next = reduceStructuredAgentSession(hydrated, {
      type: 'history-page',
      page: {
        ...page(),
        ...JSON.parse(JSON.stringify({ agentData: [...malformed, value('mode', 'build')] }))
      }
    })
    expect(heads(next)).toEqual([['mode', 'build']])
    expect(next.status).toBe('ready')
  })

  it('leaves out a malformed change and takes the rest of the frame', () => {
    const next = after(
      hydrated,
      sent(
        JSON.stringify({
          agentDataChange: { set: [...malformed, good], removed: [null, 7, 'mode'] }
        })
      )
    )
    expect(heads(next)).toEqual([
      ['todo', '1 of 5'],
      ['new', 'x']
    ])
  })

  it.each(['null', '7', '"todo"', '{}', '{"set":"todo","removed":"todo"}'])(
    'keeps what it holds when the change is %s',
    (fields) => {
      const next = after(hydrated, sent(`{"agentDataChange":${fields}}`))
      expect(heads(next)).toEqual(heads(hydrated))
    }
  )

  it('takes a value carrying fields a newer host added', () => {
    const next = after(
      hydrated,
      sent(
        JSON.stringify({
          agentDataChange: {
            set: [{ ...good, pinned: true, payload: { ...good.payload, more: 1 } }],
            removed: [],
            moved: []
          }
        })
      )
    )
    expect(heads(next)?.at(-1)).toEqual(['new', 'x'])
  })

  it('refuses a value past the value limit, keeping the one it holds', () => {
    const limit = 'x'.repeat(AGENT_DATA_VALUE_MAX_BYTES)
    const next = after(hydrated, change([value('todo', `${limit}x`), value('new', limit)]))
    expect(heads(next)).toEqual([
      ['todo', '1 of 5'],
      ['mode', 'plan'],
      ['new', limit]
    ])
  })

  it('refuses a new key past the key limit and still updates one it holds', () => {
    const many = Array.from({ length: AGENT_DATA_SESSION_KEY_LIMIT + 10 }, (_, index) =>
      value(`${index}`, 'x')
    )
    const held = after(hydrated, batch({ agentData: many }))
    expect(held.agentData).toHaveLength(AGENT_DATA_SESSION_KEY_LIMIT)
    const next = after(held, change([value('extra', 'x'), value('0', 'updated', 2)]))
    expect(next.agentData).toHaveLength(AGENT_DATA_SESSION_KEY_LIMIT)
    expect(heads(next)?.[0]).toEqual(['0', 'updated'])
  })

  it('refuses what would pass the session limit, however many frames carry it', () => {
    const big = 'x'.repeat(AGENT_DATA_VALUE_MAX_BYTES)
    let state = hydrated
    for (let index = 0; index < 200; index += 1) {
      state = after(state, change([value(`${index}`, big)]))
    }
    const bytes = Buffer.byteLength(JSON.stringify(state.agentData))
    expect(state.agentData?.length).toBeGreaterThan(20)
    expect(bytes).toBeLessThanOrEqual(AGENT_DATA_SESSION_MAX_BYTES)
  })
})
