import { describe, expect, it } from 'vitest'
import {
  buildNativeChatProviderUpdate,
  isNativeChatProviderDisplayedOn,
  normalizeNativeChatProviderChoices
} from './native-chat-providers'

const PLUGIN = 'pi-bolt-p0123456789'

describe("a plugin agent's Chat engines switch", () => {
  it('is on until the owner turns it off, with no installed CLI', () => {
    expect(isNativeChatProviderDisplayedOn({}, PLUGIN, [])).toBe(true)
    expect(isNativeChatProviderDisplayedOn({}, 'grok', [])).toBe(false)
  })

  it('keeps the choice, and still drops ids no agent has', () => {
    const update = buildNativeChatProviderUpdate({}, PLUGIN, false)

    expect(update.nativeChatProviders).toEqual({ [PLUGIN]: false })
    expect(normalizeNativeChatProviderChoices({ [PLUGIN]: false, nobody: true })).toEqual({
      [PLUGIN]: false
    })
  })
})
