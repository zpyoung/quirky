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

describe('settings.update for the native chat share switches', () => {
  it('accepts a list of SKILL.md paths, trimmed and deduplicated', () => {
    expect(
      SettingsUpdate.parse({
        nativeChatUnsharedSkills: [' /a/SKILL.md ', '/a/SKILL.md', '/b/SKILL.md']
      }).nativeChatUnsharedSkills
    ).toEqual(['/a/SKILL.md', '/b/SKILL.md'])
  })

  it('accepts an empty list to share everything again', () => {
    expect(SettingsUpdate.parse({ nativeChatUnsharedSkills: [] }).nativeChatUnsharedSkills).toEqual(
      []
    )
  })

  it('refuses a non-list, a non-string entry and a blank path', () => {
    expect(SettingsUpdate.safeParse({ nativeChatUnsharedSkills: '/a/SKILL.md' }).success).toBe(
      false
    )
    expect(SettingsUpdate.safeParse({ nativeChatUnsharedSkills: [7] }).success).toBe(false)
    expect(SettingsUpdate.safeParse({ nativeChatUnsharedSkills: ['  '] }).success).toBe(false)
  })

  it('caps what it keeps at 2,000 paths', () => {
    const paths = Array.from({ length: 2100 }, (_, index) => `/skills/${index}/SKILL.md`)
    expect(
      SettingsUpdate.parse({ nativeChatUnsharedSkills: paths }).nativeChatUnsharedSkills
    ).toHaveLength(2000)
  })
})

describe('settings.update for Work detail', () => {
  it('accepts either choice and nothing else', () => {
    expect(SettingsUpdate.parse({ nativeChatWorkDetail: 'detailed' })).toEqual({
      nativeChatWorkDetail: 'detailed'
    })
    expect(SettingsUpdate.safeParse({ nativeChatWorkDetail: 'verbose' }).success).toBe(false)
  })

  it('refuses the stored appearance blob, so a client cannot replace display keys wholesale', () => {
    expect(
      SettingsUpdate.safeParse({ nativeChatAppearance: { workDetail: 'detailed' } }).success
    ).toBe(false)
  })
})
