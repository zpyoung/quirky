import { describe, expect, it } from 'vitest'
import { mobileChatWorkDetailFromSettings } from './mobile-native-chat-work-detail-preference'

describe('mobileChatWorkDetailFromSettings', () => {
  it('takes the host value when it is one this build knows', () => {
    expect(mobileChatWorkDetailFromSettings({ nativeChatWorkDetail: 'detailed' })).toBe('detailed')
    expect(mobileChatWorkDetailFromSettings({ nativeChatWorkDetail: 'compact' })).toBe('compact')
  })

  it.each([
    ['an older host that omits the key', { nativeChatAutoName: true }],
    ['an unknown value from a newer host', { nativeChatWorkDetail: 'verbose' }],
    ['no settings at all', null]
  ])('leaves the choice to the phone for %s', (_case, settings) => {
    expect(mobileChatWorkDetailFromSettings(settings)).toBeNull()
  })
})
