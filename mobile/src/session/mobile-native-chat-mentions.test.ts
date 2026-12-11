import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../src/shared/agent-session-journal-types'
import type { AgentJournalMentionItem } from '../../../src/shared/agent-session-mention-item'
import { mobileMentionHeading, selectMobileMentions } from './mobile-native-chat-mentions'

function item(itemId: string, body: AgentJournalRenderItem['body']): AgentJournalRenderItem {
  return { itemId, revision: 1, sequence: 1, observedAt: 1, body }
}

describe('selectMobileMentions', () => {
  it('keys each mention by the row the transcript draws for it', () => {
    const mention: AgentJournalMentionItem = {
      kind: 'mention',
      direction: 'incoming',
      pingId: 'ping_1',
      replyTo: 'ping_0',
      origin: 'agent',
      peer: { handle: 'neon', sessionId: null, terminalHandle: null, agent: 'codex', name: null },
      text: 'done',
      hop: 1
    }
    const mentions = selectMobileMentions([
      item('a', { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hi' }] }),
      item('b', mention)
    ])
    expect([...mentions.keys()]).toEqual(['b'])
    expect(mentions.get('b')).toEqual(mention)
  })
})

describe('mobileMentionHeading', () => {
  const peer = { handle: 'neon', sessionId: null, terminalHandle: null, agent: 'codex', name: null }

  it('names where an outgoing ping stands once the host revises it', () => {
    expect(mobileMentionHeading({ direction: 'outgoing', peer, delivery: 'undelivered' })).toBe(
      'To @@neon · not delivered'
    )
  })

  it('distinguishes a receipt lost on restart from a confirmed failure', () => {
    expect(mobileMentionHeading({ direction: 'outgoing', peer, delivery: 'unknown' })).toBe(
      'To @@neon · delivery unconfirmed'
    )
  })

  it('draws a status a newer host adds as none', () => {
    const fromNewerHost: { delivery?: AgentJournalMentionItem['delivery'] } =
      JSON.parse('{"delivery":"bounced"}')
    expect(mobileMentionHeading({ direction: 'outgoing', peer, ...fromNewerHost })).toBe(
      'To @@neon'
    )
  })
})
