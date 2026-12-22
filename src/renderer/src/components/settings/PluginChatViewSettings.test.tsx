// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatViewChoice } from '../../../../shared/plugins/plugin-approval'
import type { PluginChatViewListEntry } from '../../../../shared/plugins/plugin-chat-view'

const REMOTE = 'remote-only-p9876543210'
const STORED = 'stored-only-p1111111111'

const mocks = vi.hoisted(() => ({
  loadHostStructuredAgents: vi.fn(),
  state: {
    settings: {},
    runtimeEnvironments: [] as { id: string; name: string }[],
    runtimeStatusByEnvironmentId: new Map()
  }
}))

// The real kit imports the whole chat, which can still be loading when the last test ends.
vi.mock('@/components/chat-view-kit/chat-view-kit-global', () => ({
  installChatViewKitGlobal: () => ({})
}))
vi.mock('@/store', () => ({
  useAppStore: (selector: (state: unknown) => unknown) => selector(mocks.state)
}))
vi.mock('@/runtime/local-runtime-capabilities', () => ({
  ensureLocalRuntimeCapabilities: async () => []
}))
vi.mock('@/runtime/host-structured-agents', () => ({
  loadHostStructuredAgents: mocks.loadHostStructuredAgents
}))
vi.mock('@/lib/chat-provider-agents', () => ({
  chatProviderAgents: (hostId: string) =>
    hostId === 'local' ? ['claude', 'codex'] : ['claude', 'codex', REMOTE],
  useHostStructuredAgentsVersion: () => 0
}))
vi.mock('@/lib/structured-agent-session-launch-label', () => ({
  structuredAgentLabel: (agent: string, hostId?: string) =>
    hostId === 'runtime:studio' && agent.startsWith('remote-only') ? 'Studio Pi' : agent
}))

const AGENT = 'pi-bolt-p0123456789'

const ENTRY = {
  viewKey: 'lab.pibolt/board',
  pluginKey: 'lab.pibolt',
  pluginName: 'Pi-Bolt',
  viewId: 'board',
  title: 'Pi-Bolt',
  defaultFor: [AGENT]
}

const READY: PluginChatViewListEntry = {
  ...ENTRY,
  state: 'ready',
  kitMajor: 1,
  view: {
    viewKey: ENTRY.viewKey,
    pluginKey: ENTRY.pluginKey,
    title: ENTRY.title,
    fingerprint: 'sha256-1',
    contentHash: 'abc',
    entryUrl: 'quirky-plugin-view://abc/view/index.mjs',
    requires: [],
    defaultFor: [AGENT]
  }
}

async function renderSettings(
  views: PluginChatViewListEntry[] | (() => Promise<PluginChatViewListEntry[]>),
  chatViewByAgent: Record<string, ChatViewChoice> = {}
): Promise<void> {
  Reflect.set(window, 'api', {
    plugins: {
      chatViews: typeof views === 'function' ? views : async () => views,
      onChatViewsChanged: () => () => {}
    }
  })
  const { PluginChatViewSettings } = await import('./PluginChatViewSettings')
  render(
    <PluginChatViewSettings
      settings={{ chatViewByAgent }}
      updateSettings={async () => {}}
      onBrowse={() => {}}
    />
  )
}

const selected = (agent: string): string | null =>
  screen.getByRole('combobox', { name: `Chat view for ${agent}` }).textContent

beforeEach(() => {
  vi.resetModules()
  localStorage.clear()
  mocks.loadHostStructuredAgents.mockClear()
  mocks.state.runtimeEnvironments = []
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  Reflect.deleteProperty(window, 'api')
})

describe('choosing a chat view per agent', () => {
  it('starts a plugin’s own agent on the plugin’s view and every other agent built in', async () => {
    await renderSettings([READY])

    await screen.findByText('Uses its own view unless you change it')
    expect(selected(AGENT)).toBe('Pi-Bolt (plugin)')
    expect(selected('claude')).toBe('Built-in')
  })

  it('says no plugin adds a view', async () => {
    await renderSettings([])

    await screen.findByText(/No plugin on this Mac adds a chat view/)
    expect(screen.getByRole('button', { name: 'Browse plugins' })).toBeTruthy()
    expect(screen.queryByRole('combobox')).toBeNull()
  })

  it('says why the chosen view is not used', async () => {
    await renderSettings([{ ...ENTRY, state: 'unavailable', reason: 'contract-unsupported' }])

    await screen.findByText(
      'Pi-Bolt’s view needs a newer Quirky, so these chats use the built-in view.'
    )
  })

  it('lists a paired computer’s agents and stored choices once, naming only the other computer', async () => {
    mocks.state.runtimeEnvironments = [{ id: 'studio', name: 'Studio' }]

    await renderSettings([READY], { [STORED]: 'builtin', claude: 'builtin' })

    await screen.findByRole('combobox', { name: 'Chat view for Studio Pi' })
    expect(screen.getByRole('combobox', { name: `Chat view for ${STORED}` })).toBeTruthy()
    expect(screen.getAllByRole('combobox', { name: 'Chat view for claude' })).toHaveLength(1)
    expect(screen.getAllByText('on Studio')).toHaveLength(1)
    await waitFor(() => expect(mocks.loadHostStructuredAgents).toHaveBeenCalled())
    expect(mocks.loadHostStructuredAgents.mock.calls.map(([hostId]) => hostId)).toEqual(['local'])
  })

  it('says a chosen view is gone, even when no view is left', async () => {
    await renderSettings([], { claude: 'lab.gone/board' })

    await screen.findByText(
      'The chosen view is no longer installed, so these chats use the built-in view.'
    )
    expect(selected('claude')).toBe('Built-in')
    expect(screen.queryByRole('combobox', { name: 'Chat view for codex' })).toBeNull()
  })

  it('says the views could not be checked, and offers to try again', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    let unreadable = true

    await renderSettings(async () => {
      if (unreadable) {
        throw new Error('the list broke')
      }
      return [READY]
    })

    await screen.findByText('Chat views couldn’t be checked, so these chats use the built-in view.')
    expect(screen.queryByText(/No plugin on this Mac adds a chat view/)).toBeNull()

    unreadable = false
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))

    await screen.findByText('Uses its own view unless you change it')
  })

  it('says once that plugin recovery mode is on, and calls no chosen view removed', async () => {
    Reflect.set(window, 'api', {
      plugins: {
        chatViews: async () => [],
        chatViewsInRecovery: async () => true,
        onChatViewsChanged: () => () => {}
      }
    })
    const { PluginChatViewSettings } = await import('./PluginChatViewSettings')
    render(
      <PluginChatViewSettings
        settings={{ chatViewByAgent: { claude: 'lab.gone/board', codex: 'lab.gone/board' } }}
        updateSettings={async () => {}}
        onBrowse={() => {}}
      />
    )

    await screen.findByText('Quirky is in plugin recovery mode, so chats use the built-in view.')
    expect(screen.queryByText(/no longer installed|couldn’t be checked/)).toBeNull()
    expect(screen.queryByText(/No plugin on this Mac adds a chat view/)).toBeNull()
    expect(screen.queryByRole('combobox')).toBeNull()
  })
})
