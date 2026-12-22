import { describe, expect, it } from 'vitest'
import {
  CHAT_PROVIDER_ID,
  chatIdentity,
  chatIdentityLabel,
  isChatProviderAgent,
  resolveNewChatEngine
} from './chat-provider'
import { isTuiAgent } from './tui-agent-config'

describe('chatIdentityLabel', () => {
  it('names the provider and the engine', () => {
    expect(chatIdentityLabel({ engine: 'claude' })).toBe('Chat · Claude')
  })

  it('adds the model after the engine', () => {
    expect(chatIdentityLabel({ engine: 'claude', model: 'Opus 5.5' })).toBe(
      'Chat · Claude Opus 5.5'
    )
  })

  it.each(['pi', 'unknown'])('shows a given engine name %s as written', (name) => {
    expect(chatIdentityLabel({ engine: 'claude' }, undefined, name)).toBe(`Chat · ${name}`)
  })

  it('shows the raw model id when no display name is known', () => {
    expect(chatIdentityLabel({ engine: 'codex', model: 'gpt-5.6-sol' })).toBe(
      'Chat · Codex gpt-5.6-sol'
    )
  })

  it('shows the catalog display name in place of the raw model id when one is given', () => {
    expect(chatIdentityLabel({ engine: 'codex', model: 'gpt-5.6-sol' }, 'GPT-5.6 Sol')).toBe(
      'Chat · Codex GPT-5.6 Sol'
    )
  })

  it('falls back to the raw model id when the display name is empty', () => {
    expect(chatIdentityLabel({ engine: 'codex', model: 'gpt-5.6-sol' }, '')).toBe(
      'Chat · Codex gpt-5.6-sol'
    )
  })

  it('passes an engine without a well-known name through as is', () => {
    expect(chatIdentityLabel({ engine: 'acme' })).toBe('Chat · acme')
  })
})

describe('the chat provider id', () => {
  it('is never a terminal agent', () => {
    expect(CHAT_PROVIDER_ID).toBe('chat')
    expect(isTuiAgent(CHAT_PROVIDER_ID)).toBe(false)
  })

  it('is recognised only as itself', () => {
    expect(isChatProviderAgent('chat')).toBe(true)
    expect(isChatProviderAgent('claude')).toBe(false)
    expect(isChatProviderAgent(undefined)).toBe(false)
  })

  it('builds an identity that keeps the engine and drops an absent model', () => {
    expect(chatIdentity('claude')).toEqual({ provider: 'chat', engine: 'claude' })
    expect(chatIdentity('claude', 'Opus 5.5')).toEqual({
      provider: 'chat',
      engine: 'claude',
      model: 'Opus 5.5'
    })
  })
})

describe('resolveNewChatEngine', () => {
  const AVAILABLE = ['claude', 'codex', 'pi']

  it('takes the requested engine when the host can run it', () => {
    expect(
      resolveNewChatEngine({
        requested: 'codex',
        settings: { newChatEngine: { agent: 'claude', model: 'opus' } },
        available: AVAILABLE
      })
    ).toEqual({ engine: 'codex' })
  })

  it('falls through to New chats start on, with its model, when the request cannot run', () => {
    expect(
      resolveNewChatEngine({
        requested: 'grok',
        settings: { newChatEngine: { agent: 'codex', model: 'gpt-5.6-sol' } },
        available: AVAILABLE
      })
    ).toEqual({ engine: 'codex', model: 'gpt-5.6-sol' })
  })

  it('returns New chats start on without a model when none was saved', () => {
    expect(
      resolveNewChatEngine({
        settings: { newChatEngine: { agent: 'pi' } },
        available: AVAILABLE
      })
    ).toEqual({ engine: 'pi' })
  })

  it('takes the first available engine the user has not switched off', () => {
    expect(
      resolveNewChatEngine({
        settings: { nativeChatProviders: { claude: false } },
        available: AVAILABLE
      })
    ).toEqual({ engine: 'codex' })
  })

  it('skips a saved start engine this host cannot run', () => {
    expect(
      resolveNewChatEngine({
        settings: { newChatEngine: { agent: 'grok' } },
        available: AVAILABLE
      })
    ).toEqual({ engine: 'claude' })
  })

  it('skips only the engine the user switched off', () => {
    expect(
      resolveNewChatEngine({
        settings: { nativeChatProviders: { pi: false } },
        available: ['pi', 'codex']
      })
    ).toEqual({ engine: 'codex' })
  })

  it.each([
    ['nothing is available', [], {}],
    [
      'every available engine is switched off',
      ['claude', 'codex'],
      {
        nativeChatProviders: { claude: false, codex: false }
      }
    ]
  ])('has no engine when %s', (_label, available, settings) => {
    expect(resolveNewChatEngine({ settings, available })).toEqual({ engine: null })
  })
})
