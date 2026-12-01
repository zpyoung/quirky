import { describe, expect, it } from 'vitest'
import { SettingsUpdate } from './client-settings-params'

describe('settings.update for Chat as a provider', () => {
  it('accepts the Chat default and the engine new chats start on', () => {
    expect(
      SettingsUpdate.parse({
        defaultAgentOpensChat: true,
        newChatEngine: { agent: 'codex', model: 'gpt-5.6-sol' }
      })
    ).toEqual({
      defaultAgentOpensChat: true,
      newChatEngine: { agent: 'codex', model: 'gpt-5.6-sol' }
    })
  })

  it('accepts an engine with no model, and null to clear it', () => {
    expect(SettingsUpdate.parse({ newChatEngine: { agent: 'claude' } }).newChatEngine).toEqual({
      agent: 'claude'
    })
    expect(SettingsUpdate.parse({ newChatEngine: null }).newChatEngine).toBeNull()
  })

  it('refuses an engine that is not an agent id, and a non-boolean default', () => {
    expect(SettingsUpdate.safeParse({ newChatEngine: { agent: 'Not A Slug!' } }).success).toBe(
      false
    )
    expect(SettingsUpdate.safeParse({ defaultAgentOpensChat: 'yes' }).success).toBe(false)
  })

  it('still refuses the retired Chat UI switch', () => {
    expect(SettingsUpdate.safeParse({ experimentalNativeChat: true }).success).toBe(false)
  })
})
