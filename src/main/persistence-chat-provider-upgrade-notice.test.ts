import {
  closeTestStores,
  testState,
  createStore,
  readDataFile,
  writeDataFile
} from './persistence-test-harness'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'quirky-chat-provider-upgrade-'))
})
afterEach(async () => {
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

async function reopen(): Promise<ReturnType<typeof createStore>> {
  await closeTestStores()
  return createStore()
}

describe('the Chat UI carry-over', () => {
  it('makes Chat the default agent when the saved default can run as a chat', () => {
    writeDataFile({
      settings: {
        experimentalNativeChat: true,
        openAgentTabsInChatByDefault: true,
        defaultTuiAgent: 'claude',
        nativeChatProviders: { pi: false }
      }
    })
    const store = createStore()

    expect(store.getSettings()).toMatchObject({
      defaultAgentOpensChat: true,
      newChatEngine: { agent: 'claude' },
      defaultTuiAgent: 'claude',
      nativeChatProviders: { pi: false }
    })
    expect(store.getChatProviderUpgradeNotice()).toBe('default-became-chat')
  })

  it.each([
    ['null', { defaultTuiAgent: null }],
    ['absent', {}]
  ])(
    'makes Chat the default agent and leaves the engine to auto-pick when the default is %s',
    (_label, saved) => {
      writeDataFile({
        settings: { experimentalNativeChat: true, openAgentTabsInChatByDefault: true, ...saved }
      })
      const store = createStore()

      expect(store.getSettings().defaultAgentOpensChat).toBe(true)
      expect(store.getSettings()).not.toHaveProperty('newChatEngine')
      expect(store.getChatProviderUpgradeNotice()).toBe('default-became-chat')
    }
  )

  it.each([
    ['an agent with no chat engine', { defaultTuiAgent: 'aider' }],
    ['the blank shell', { defaultTuiAgent: 'blank' }],
    [
      'an engine switched off in Chat engines',
      { defaultTuiAgent: 'claude', nativeChatProviders: { claude: false } }
    ]
  ])('leaves the defaults alone when the default is %s', (_label, saved) => {
    writeDataFile({
      settings: { experimentalNativeChat: true, openAgentTabsInChatByDefault: true, ...saved }
    })
    const store = createStore()

    expect(store.getSettings().defaultAgentOpensChat).toBe(false)
    expect(store.getSettings()).not.toHaveProperty('newChatEngine')
    expect(store.getSettings().defaultTuiAgent).toBe(saved.defaultTuiAgent)
    expect(store.getChatProviderUpgradeNotice()).toBe('default-unchanged')
  })

  it('leaves a profile whose new tabs opened in the terminal on that default', () => {
    writeDataFile({
      settings: {
        experimentalNativeChat: true,
        openAgentTabsInChatByDefault: false,
        defaultTuiAgent: 'claude'
      }
    })
    const store = createStore()

    expect(store.getSettings().defaultAgentOpensChat).toBe(false)
    expect(store.getChatProviderUpgradeNotice()).toBe('default-unchanged')
  })

  it.each([
    ['Chat UI off', { experimentalNativeChat: false }],
    ['Chat UI never saved', {}]
  ])('changes nothing and shows no notice for a profile with %s', (_label, saved) => {
    writeDataFile({ settings: { ...saved, defaultTuiAgent: 'codex' } })
    const store = createStore()

    expect(store.getSettings().defaultAgentOpensChat).toBe(false)
    expect(store.getSettings().defaultTuiAgent).toBe('codex')
    expect(store.getChatProviderUpgradeNotice()).toBeNull()
  })

  it('shows no notice for a brand new profile', () => {
    expect(createStore().getChatProviderUpgradeNotice()).toBeNull()
  })

  it('strips the retired Chat UI switch from the loaded settings', () => {
    writeDataFile({
      settings: { experimentalNativeChat: true, openAgentTabsInChatByDefault: true }
    })
    expect(createStore().getSettings()).not.toHaveProperty('experimentalNativeChat')
  })
})

describe('the carry-over runs once', () => {
  const SAVED = {
    experimentalNativeChat: true,
    openAgentTabsInChatByDefault: true,
    defaultTuiAgent: 'claude'
  }

  it('persists the decision and the notice, so a restart does not decide again', async () => {
    writeDataFile({ settings: SAVED })
    const store = createStore()
    store.flush()

    expect(readDataFile()).toMatchObject({
      chatProviderUpgradeNotice: 'default-became-chat',
      settings: { defaultAgentOpensChat: true, newChatEngine: { agent: 'claude' } }
    })

    store.updateSettings({ defaultAgentOpensChat: false })
    store.flush()
    const restarted = await reopen()

    expect(restarted.getSettings().defaultAgentOpensChat).toBe(false)
    expect(restarted.getChatProviderUpgradeNotice()).toBe('default-became-chat')
  })

  it('stops owing the notice once it was shown, across restarts', async () => {
    writeDataFile({ settings: SAVED })
    const store = createStore()
    store.markChatProviderUpgradeNoticeShown()
    expect(store.getChatProviderUpgradeNotice()).toBeNull()
    store.flush()

    expect(readDataFile()).toHaveProperty('chatProviderUpgradeNotice', 'shown')
    expect((await reopen()).getChatProviderUpgradeNotice()).toBeNull()
  })

  it('does not decide again when a downgrade brought the switch back', () => {
    writeDataFile({
      settings: { ...SAVED, defaultAgentOpensChat: false },
      chatProviderUpgradeNotice: 'shown'
    })
    const store = createStore()

    expect(store.getSettings().defaultAgentOpensChat).toBe(false)
    expect(store.getSettings()).not.toHaveProperty('newChatEngine')
    expect(store.getChatProviderUpgradeNotice()).toBeNull()
  })

  it('keeps an unshown notice until it is marked', async () => {
    writeDataFile({ settings: SAVED })
    const first = createStore()
    first.flush()

    expect((await reopen()).getChatProviderUpgradeNotice()).toBe('default-became-chat')
  })

  it('ignores an unreadable saved notice and decides from the saved switch', () => {
    writeDataFile({ settings: SAVED, chatProviderUpgradeNotice: 'nonsense' })
    expect(createStore().getChatProviderUpgradeNotice()).toBe('default-became-chat')
  })
})
