import { describe, expect, it, vi } from 'vitest'
import type {
  AgentJournalRenderItem,
  AgentJournalSnapshot
} from '../../../shared/agent-session-journal-types'
import {
  advancesAgentSessionReadPosition,
  type AgentSessionReadPosition
} from '../../../shared/agent-session-read-position'
import type { AgentSessionReadPositionStore } from '../agent-session-journal/agent-session-read-position-table'
import { createStructuredAgentSessionReadPositions } from './structured-agent-session-read-positions'

function reply(itemId: string, sequence: number): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    sequence,
    observedAt: sequence,
    body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: itemId }] }
  }
}

function memoryStore(): AgentSessionReadPositionStore {
  const rows = new Map<string, AgentSessionReadPosition>()
  return {
    read: (owner, sessionId) => rows.get(`${owner}:${sessionId}`) ?? null,
    advance: (owner, sessionId, candidate) => {
      const key = `${owner}:${sessionId}`
      const stored = rows.get(key) ?? null
      if (advancesAgentSessionReadPosition(stored, candidate)) {
        rows.set(key, candidate)
        return candidate
      }
      return stored
    }
  }
}

function harness() {
  let journal: Pick<AgentJournalSnapshot, 'cursor' | 'items'> = {
    cursor: { epoch: 'e1', sequence: 10 },
    items: [reply('r1', 1), reply('r2', 2), reply('r3', 3), reply('r4', 4)]
  }
  const snapshot = vi.fn(() => journal)
  const positions = createStructuredAgentSessionReadPositions({
    store: memoryStore(),
    journal: async () => ({
      get epoch() {
        return journal.cursor.epoch
      },
      item: (itemId) => journal.items.find((each) => each.itemId === itemId) ?? null,
      snapshot
    })
  })
  return {
    positions,
    snapshot,
    replaceEpoch: (items: AgentJournalRenderItem[]) => {
      journal = { cursor: { epoch: 'e2', sequence: items.length }, items }
    }
  }
}

const at = (itemId: string, sequence: number, epoch = 'e1'): AgentSessionReadPosition => ({
  epoch,
  itemId,
  position: { sequence, index: 0 }
})

describe('structured agent session read positions', () => {
  it('reads two of four replies on one device and points another at the third', async () => {
    const { positions } = harness()
    expect(await positions.read('s1')).toEqual({ position: null })
    await positions.markRead('s1', at('r2', 2))
    expect(await positions.read('s1')).toEqual({
      position: at('r2', 2),
      firstUnreadReplyItemId: 'r3'
    })
  })

  it('ignores a stale retry that arrives after a later reply was read', async () => {
    const { positions } = harness()
    await positions.markRead('s1', at('r3', 3))
    expect(await positions.markRead('s1', at('r1', 1))).toEqual({ position: at('r3', 3) })
  })

  // marks arrive on every scroll, so each one checks the one reply rather than copying the journal
  it('marks a reply read without taking a journal snapshot', async () => {
    const { positions, snapshot } = harness()
    expect(await positions.markRead('s1', at('r2', 2))).toEqual({ position: at('r2', 2) })
    expect(snapshot).not.toHaveBeenCalled()
  })

  it('rejects an item the journal does not hold', async () => {
    const { positions } = harness()
    await positions.markRead('s1', at('r1', 1))
    expect(await positions.markRead('s1', at('ghost', 9))).toEqual({ position: at('r1', 1) })
  })

  it('forgets the place when the epoch is replaced and refuses writes for the old one', async () => {
    const { positions, replaceEpoch } = harness()
    await positions.markRead('s1', at('r4', 4))
    replaceEpoch([reply('n1', 1)])
    expect(await positions.read('s1')).toEqual({ position: null })
    expect(await positions.markRead('s1', at('r4', 4))).toEqual({ position: null })
    expect(await positions.markRead('s1', at('n1', 1, 'e2'))).toEqual({
      position: at('n1', 1, 'e2')
    })
  })
})
