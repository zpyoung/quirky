import { describe, expect, it } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../src/shared/agent-session-journal-types'
import type { AgentJournalPeerCardItem } from '../../../src/shared/consult/consult-journal-items'
import { mergeItems } from '../../../src/shared/structured-agent-session-history-state'
import { projectStructuredAgentSessionMessages } from '../../../src/shared/structured-agent-session-message-projection'
import { selectMobileConsultRows } from './mobile-native-chat-consult-items'
import { foldMobileNativeChatMessages } from './mobile-native-chat-render-data'

function item(
  itemId: string,
  sequence: number,
  body: AgentJournalItemBody
): AgentJournalRenderItem {
  return { itemId, revision: 1, sequence, observedAt: sequence, body }
}

function card(
  itemId: string,
  sequence: number,
  fields: Partial<AgentJournalPeerCardItem> = {}
): AgentJournalRenderItem {
  return item(itemId, sequence, {
    kind: 'peer-card',
    consultId: 'c1',
    peerSessionId: `session-${itemId}`,
    peerKey: `saved:${itemId}`,
    peer: {
      name: itemId,
      agent: 'claude',
      model: 'claude-fable-5-2',
      effort: null,
      color: 'peer-1',
      harnessVersion: null
    },
    askedBy: 'owner',
    brief: 'is it safe?',
    debate: null,
    state: 'replied',
    activity: null,
    reply: 'yes',
    failure: null,
    usage: null,
    modelChangedFrom: null,
    startedAt: sequence,
    finishedAt: null,
    ...fields
  })
}

function round(itemId: string, sequence: number, roundNumber: number): AgentJournalRenderItem {
  return item(itemId, sequence, {
    kind: 'debate-round',
    debateId: 'd1',
    peerName: 'neon',
    topic: 'caches',
    round: roundNumber,
    rounds: 3,
    state: 'running',
    summaryItemId: null,
    decision: { state: 'available', decisionId: null, reason: null }
  })
}

const owner = (sequence: number): AgentJournalRenderItem =>
  item(`user-${sequence}`, sequence, {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: '@@neon @@fable is it safe?' }]
  })

describe('selectMobileConsultRows', () => {
  it('draws a fan-out in finish order in the rows its cards already hold (SC-6, SC-16)', () => {
    const rows = selectMobileConsultRows([
      owner(1),
      card('neon', 2, { state: 'running' }),
      card('fable', 3, { finishedAt: 40 }),
      card('sol', 4, { finishedAt: 20 })
    ])

    expect(['neon', 'fable', 'sol'].map((id) => rows.get(id)?.item.itemId)).toEqual([
      'sol',
      'fable',
      'neon'
    ])
  })

  it('draws the newest revision of a card where its first write drew', () => {
    const rows = selectMobileConsultRows([
      card('neon', 2, { state: 'running' }),
      item('prose', 3, { kind: 'message', role: 'assistant', blocks: [] }),
      card('neon', 4, { state: 'replied', reply: 'safe if the renew happens first' })
    ])

    const row = rows.get('neon')
    expect(row?.kind === 'peer-card' && row.item.body.reply).toBe('safe if the renew happens first')
    expect(rows.size).toBe(1)
  })

  it('offers Continue to lead on the last card of a paused owner consult only (SC-13, SC-32)', () => {
    const paused = selectMobileConsultRows([
      owner(1),
      card('neon', 2, { state: 'failed', finishedAt: 30 }),
      card('fable', 3, { finishedAt: 10 })
    ])
    const continueOn = [...paused.values()].flatMap((row) =>
      row.kind === 'peer-card' && row.continueToLead ? [row.item.itemId] : []
    )
    expect(continueOn).toEqual(['neon'])

    const answered = selectMobileConsultRows([
      owner(1),
      card('neon', 2, { state: 'failed', finishedAt: 30 }),
      owner(5)
    ])
    const row = answered.get('neon')
    expect(row?.kind === 'peer-card' && row.continueToLead).toBe(false)
  })

  it('gives the debate controls to its newest round only (SC-22, SC-24)', () => {
    const rows = selectMobileConsultRows([round('r1', 1, 1), round('r2', 5, 2)])

    const latest = (id: string) => {
      const row = rows.get(id)
      return row?.kind === 'debate-round' && row.latest
    }
    expect([latest('r1'), latest('r2')]).toEqual([false, true])
  })

  it('keys each consult row to the one transcript row the phone draws for its item', () => {
    const first = [owner(1), card('neon', 2, { state: 'running' }), round('r1', 3, 1)]
    const revised = mergeItems(first, [{ ...card('neon', 2, { reply: 'done' }), revision: 2 }], [])
    const drawn = foldMobileNativeChatMessages(
      projectStructuredAgentSessionMessages(revised, [], []),
      'claude'
    )
    const rows = selectMobileConsultRows(revised)

    const consultRows = drawn.filter((message) => rows.has(message.id))
    expect(consultRows.map((message) => [message.id, message.role])).toEqual([
      ['neon', 'system'],
      ['r1', 'system']
    ])
    const neon = rows.get('neon')
    expect(neon?.kind === 'peer-card' && neon.item.body.reply).toBe('done')
  })

  it('keeps a row object while its item is unchanged, so a memoized row is not redrawn', () => {
    const neon = card('neon', 2, { finishedAt: 10 })
    const before = selectMobileConsultRows([owner(1), neon])
    const after = selectMobileConsultRows([
      owner(1),
      neon,
      item('prose', 3, { kind: 'message', role: 'assistant', blocks: [] })
    ])

    expect(after.get('neon')).toBe(before.get('neon'))
  })
})
