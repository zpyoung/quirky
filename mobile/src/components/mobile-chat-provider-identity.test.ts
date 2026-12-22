import { describe, expect, it } from 'vitest'
import { mobileChatIdentityOf, mobileChatIdentityText } from './mobile-chat-provider-identity'

describe('mobile chat identity', () => {
  it('reads a status row marked as a chat by its engine', () => {
    expect(mobileChatIdentityOf({ chatProvider: true, agentType: 'claude' })).toEqual({
      engine: 'claude'
    })
  })

  it('reads a worktree row the host rewrote to chat by its engine and model', () => {
    expect(
      mobileChatIdentityOf({
        chatProvider: true,
        agentType: 'chat',
        engine: 'codex',
        model: 'gpt-5'
      })
    ).toEqual({ engine: 'codex', model: 'gpt-5' })
  })

  it('reads a session tab by its agent', () => {
    expect(mobileChatIdentityOf({ chatProvider: true, agent: 'claude' })).toEqual({
      engine: 'claude'
    })
  })

  it('leaves a terminal agent alone', () => {
    expect(mobileChatIdentityOf({ agentType: 'claude' })).toBeNull()
    expect(mobileChatIdentityOf({ agent: 'claude' })).toBeNull()
  })

  it('keeps a chat whose engine is unknown as plain Chat', () => {
    const identity = mobileChatIdentityOf({ agentType: 'chat' })
    expect(identity).toEqual({ engine: null })
    expect(identity && mobileChatIdentityText(identity)).toBe('Chat')
  })

  it.each(['pi', 'unknown'])('shows a plugin agent named %s by that name', (name) => {
    expect(mobileChatIdentityText({ engine: 'helper-p0123456789' }, name)).toBe(`Chat · ${name}`)
  })

  it('words a chat the way every surface does', () => {
    expect(mobileChatIdentityText({ engine: 'claude', model: 'Opus 5.5' })).toBe(
      'Chat · Claude Opus 5.5'
    )
  })
})
