import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const settings: { newChatEngine?: { agent: string } } = {}
  return {
    toast: vi.fn(),
    markShown: vi.fn(() => Promise.resolve()),
    openSettingsPage: vi.fn(),
    openSettingsTarget: vi.fn(),
    settings
  }
})

vi.mock('sonner', () => ({ toast: mocks.toast }))
vi.mock('@/i18n/i18n', () => ({
  translate: (_key: string, fallback: string, values?: Record<string, string>) =>
    fallback.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => values?.[name] ?? '')
}))
vi.mock('@/lib/structured-agent-session-launch-label', () => ({
  structuredAgentLabel: (agent: string) => (agent === 'claude' ? 'Claude' : agent)
}))
vi.mock('../store', () => ({
  useAppStore: {
    getState: () => ({
      settings: mocks.settings,
      openSettingsPage: mocks.openSettingsPage,
      openSettingsTarget: mocks.openSettingsTarget
    })
  }
}))

import { showChatProviderUpgradeNotice } from './use-onboarding-and-feature-tips-chat-notice'

type ToastOptions = {
  description: string
  action: { label: string; onClick: () => void }
  cancel: { label: string; onClick: () => void }
  onDismiss: () => void
}

function shownToast(): { title: string; options: ToastOptions } {
  const [title, options] = mocks.toast.mock.calls[0]
  return { title, options }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.settings.newChatEngine = { agent: 'claude' }
  vi.stubGlobal('window', {
    api: { onboarding: { markChatProviderUpgradeNoticeShown: mocks.markShown } }
  })
})

describe('showChatProviderUpgradeNotice', () => {
  it('names the engine the default agent became a chat on', () => {
    showChatProviderUpgradeNotice('default-became-chat')
    const { title, options } = shownToast()
    expect(title).toBe('Chat is now its own provider')
    expect(options.description).toBe(
      'Your default agent is now Chat on Claude, so new tabs still open chats. Claude, Codex and the other agents always open in a terminal.'
    )
    expect(options.action.label).toBe('Open settings')
    expect(options.cancel.label).toBe('Got it')
  })

  it('drops the engine when the default picks one automatically', () => {
    delete mocks.settings.newChatEngine
    showChatProviderUpgradeNotice('default-became-chat')
    expect(shownToast().options.description).toBe(
      'Your default agent is now Chat, so new tabs still open chats. Claude, Codex and the other agents always open in a terminal.'
    )
  })

  it('points a default that cannot chat at the New tab menu', () => {
    showChatProviderUpgradeNotice('default-unchanged')
    expect(shownToast().options.description).toBe(
      'Pick Chat from the New tab menu. Claude, Codex and the other agents always open in a terminal.'
    )
  })

  it('records the notice once when Open settings is pressed and the toast then dismisses', () => {
    showChatProviderUpgradeNotice('default-became-chat')
    const { options } = shownToast()
    options.action.onClick()
    options.onDismiss()
    expect(mocks.markShown).toHaveBeenCalledTimes(1)
    expect(mocks.openSettingsTarget).toHaveBeenCalledWith({
      pane: 'chat',
      repoId: null,
      sectionId: 'chat-new-chat-engine'
    })
    expect(mocks.openSettingsPage).toHaveBeenCalledTimes(1)
  })

  it.each(['cancel', 'dismiss'] as const)('records the notice on %s', (path) => {
    showChatProviderUpgradeNotice('default-unchanged')
    const { options } = shownToast()
    if (path === 'cancel') {
      options.cancel.onClick()
    } else {
      options.onDismiss()
    }
    expect(mocks.markShown).toHaveBeenCalledTimes(1)
    expect(mocks.openSettingsPage).not.toHaveBeenCalled()
  })
})
