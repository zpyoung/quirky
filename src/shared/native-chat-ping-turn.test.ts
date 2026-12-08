import { describe, expect, it } from 'vitest'
import { formatAgentMentionTurn, type AgentMentionTurn } from './agent-mention-turn-text'
import { readNativeChatPingTurn } from './native-chat-ping-turn'

const sender = { handle: 'alpha', agent: 'claude', name: 'Fix login', kind: 'structured' as const }
const from = (turn: AgentMentionTurn) => ({
  kind: 'agent',
  senders: [],
  orchestration: {
    message: 'ping',
    pingId: turn.pingId,
    replyTo: turn.replyTo,
    hop: 1,
    origin: turn.origin,
    handle: turn.sender.handle
  }
})

describe('readNativeChatPingTurn', () => {
  it.each<[string, Pick<AgentMentionTurn, 'origin' | 'replyTo' | 'cliCommand'>]>([
    ['agent ping', { origin: 'agent', replyTo: null }],
    ['user ping', { origin: 'user', replyTo: null }],
    [
      'reply from a dev build',
      { origin: 'agent', replyTo: 'ping_previous1', cliCommand: 'quirky-dev' }
    ]
  ])('shows only what the sender wrote of a %s', (_label, shape) => {
    const turn: AgentMentionTurn = {
      sender,
      pingId: 'ping_abcdefgh',
      text: 'check the failing test\n\nthen tell me',
      ...shape
    }

    const read = readNativeChatPingTurn({ from: from(turn), text: formatAgentMentionTurn(turn) })

    expect(read?.text).toBe('check the failing test\n\nthen tell me')
    expect(read?.ping).toMatchObject({ handle: 'alpha', origin: shape.origin })
  })

  it('reads no ping from a message without a ping source', () => {
    expect(readNativeChatPingTurn({ text: 'hello' })).toBeNull()
    expect(
      readNativeChatPingTurn({
        from: { kind: 'agent', senders: [], orchestration: null },
        text: 'hello'
      })
    ).toBeNull()
  })
})
