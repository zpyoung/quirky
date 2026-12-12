import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from './agent-session-journal-types'
import {
  advancesAgentSessionReadPosition,
  firstAgentSessionReplyAfter,
  liveAgentSessionReadPosition,
  verifiedAgentSessionReadPosition,
  type AgentSessionReadPosition
} from './agent-session-read-position'

const EPOCH = 'epoch-1'

function reply(
  itemId: string,
  sequence: number,
  sequenceIndex = 0,
  extra: Partial<AgentJournalRenderItem> = {}
): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    sequence,
    sequenceIndex,
    observedAt: 1_000 + sequence,
    body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: itemId }] },
    ...extra
  }
}

function at(itemId: string, sequence: number, index = 0, epoch = EPOCH): AgentSessionReadPosition {
  return { epoch, itemId, position: { sequence, index } }
}

const snapshot = (items: AgentJournalRenderItem[]) => ({
  epoch: EPOCH,
  item: (itemId: string) => items.find((each) => each.itemId === itemId) ?? null
})

describe('verifiedAgentSessionReadPosition', () => {
  it('accepts a root reply at the place the journal gives it', () => {
    expect(verifiedAgentSessionReadPosition(snapshot([reply('r1', 3)]), at('r1', 3))).toEqual(
      at('r1', 3)
    )
  })

  it('counts an item with several prose blocks as one reply', () => {
    const item = reply('r1', 3)
    const twoBlocks: AgentJournalRenderItem = {
      ...item,
      body: {
        kind: 'message',
        role: 'assistant',
        blocks: [
          { type: 'text', text: 'first' },
          { type: 'text', text: 'second' }
        ]
      }
    }
    expect(verifiedAgentSessionReadPosition(snapshot([twoBlocks]), at('r1', 3))).toEqual(
      at('r1', 3)
    )
  })

  const rejected: [string, AgentJournalRenderItem[], AgentSessionReadPosition][] = [
    ['an item the journal does not hold', [reply('r1', 3)], at('missing', 3)],
    ['a place the journal does not give the item', [reply('r1', 3)], at('r1', 4)],
    ['a replaced epoch', [reply('r1', 3)], at('r1', 3, 0, 'epoch-0')],
    ['a subagent reply', [reply('r1', 3, 0, { agentId: 'child-1' })], at('r1', 3)],
    [
      'a thought',
      [
        {
          ...reply('r1', 3),
          body: { kind: 'message', role: 'reasoning', blocks: [{ type: 'text', text: 'hmm' }] }
        }
      ],
      at('r1', 3)
    ],
    [
      'a tool call',
      [
        {
          ...reply('r1', 3),
          body: { kind: 'tool-call', name: 'Bash', input: null, state: 'completed' }
        }
      ],
      at('r1', 3)
    ]
  ]
  it.each(rejected)('rejects %s', (_case, items, candidate) => {
    expect(verifiedAgentSessionReadPosition(snapshot(items), candidate)).toBeNull()
  })
})

describe('advancesAgentSessionReadPosition', () => {
  it('ignores a stale or repeated write', () => {
    expect(advancesAgentSessionReadPosition(at('r2', 5), at('r1', 3))).toBe(false)
    expect(advancesAgentSessionReadPosition(at('r2', 5), at('r2', 5))).toBe(false)
  })

  it('orders replies one row created by their place in that row', () => {
    expect(advancesAgentSessionReadPosition(at('a', 5, 0), at('b', 5, 1))).toBe(true)
    expect(advancesAgentSessionReadPosition(at('b', 5, 1), at('a', 5, 0))).toBe(false)
  })

  it('replaces a position from an earlier epoch', () => {
    expect(advancesAgentSessionReadPosition(at('r9', 50, 0, 'epoch-0'), at('r1', 1))).toBe(true)
  })
})

describe('reading the saved place', () => {
  it('drops a position whose epoch was replaced', () => {
    expect(liveAgentSessionReadPosition(at('r1', 3, 0, 'epoch-0'), EPOCH)).toBeNull()
    expect(liveAgentSessionReadPosition(at('r1', 3), EPOCH)).toEqual(at('r1', 3))
  })

  it('names the first later reply in journal order, including one sharing a row', () => {
    const items = [reply('r3', 9), reply('r2b', 5, 1), reply('r1', 3), reply('r2a', 5, 0)]
    expect(firstAgentSessionReplyAfter(items, { sequence: 5, index: 0 })).toBe('r2b')
    expect(firstAgentSessionReplyAfter(items, { sequence: 9, index: 0 })).toBeNull()
  })
})
