// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PluginChatViewListEntry } from '../../../../shared/plugins/plugin-chat-view'

vi.mock('@/runtime/local-runtime-capabilities', () => ({
  ensureLocalRuntimeCapabilities: async () => []
}))
vi.mock('@/runtime/host-structured-agents', () => ({ loadHostStructuredAgents: vi.fn() }))
vi.mock('@/lib/chat-provider-agents', () => ({
  chatProviderAgents: () => ['claude', 'codex'],
  useHostStructuredAgentsVersion: () => 0
}))
vi.mock('@/lib/structured-agent-session-launch-label', () => ({
  structuredAgentLabel: (agent: string) => agent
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

async function renderSettings(views: PluginChatViewListEntry[]): Promise<void> {
  Reflect.set(window, 'api', {
    plugins: { chatViews: async () => views, onChatViewsChanged: () => () => {} }
  })
  const { PluginChatViewSettings } = await import('./PluginChatViewSettings')
  render(
    <PluginChatViewSettings
      settings={{ chatViewByAgent: {} }}
      updateSettings={async () => {}}
      onBrowse={() => {}}
    />
  )
}

const selected = (agent: string): string | null =>
  screen.getByRole('combobox', { name: `Chat view for ${agent}` }).textContent

beforeEach(() => vi.resetModules())
afterEach(() => {
  cleanup()
  Reflect.deleteProperty(window, 'api')
})

describe('choosing a chat view per agent', () => {
  it('starts a plugin’s own agent on the plugin’s view and every other agent built in', async () => {
    await renderSettings([
      {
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
    ])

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
})
