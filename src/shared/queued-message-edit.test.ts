import { describe, expect, it } from 'vitest'
import type { AgentJournalMessageItem } from './agent-session-journal-types'
import { formatAgentMentionTurn } from './agent-mention-turn-text'
import type { AgentMessageSource } from './agent-session-message-source'
import { queuedMessageEditableText, queuedMessageWithEdit } from './queued-message-edit'

const pingSource: AgentMessageSource = {
  kind: 'agent',
  senders: [],
  orchestration: {
    message: 'ping',
    pingId: 'ping_abcdefgh',
    replyTo: null,
    hop: 1,
    origin: 'agent',
    handle: 'alpha'
  }
}

const body = (text: string, from?: AgentMessageSource): AgentJournalMessageItem => ({
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text }],
  ...(from ? { from } : {})
})

describe('queued ping edits', () => {
  const wrapped = formatAgentMentionTurn({
    sender: { handle: 'alpha', agent: 'claude', name: null, kind: 'structured' },
    origin: 'agent',
    pingId: 'ping_abcdefgh',
    replyTo: null,
    text: 'check the failing test'
  })

  it('refuses to edit a ping, whose wrapper an edit would drop', () => {
    const ping = body(wrapped, pingSource)
    expect(queuedMessageEditableText(ping)).toBeNull()
    expect(queuedMessageWithEdit(ping, { text: 'check the failing test' })).toEqual({
      ok: false,
      reason: 'not-editable'
    })
  })

  it('still edits a person draft and another agent message that is not a ping', () => {
    expect(queuedMessageEditableText(body('hello'))).toBe('hello')
    const mail = body('hello', { kind: 'agent', senders: [], orchestration: null })
    expect(queuedMessageEditableText(mail)).toBe('hello')
  })
})
