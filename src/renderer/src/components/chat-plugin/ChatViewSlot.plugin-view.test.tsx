// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ComponentType } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PluginChatViewProps } from '../../../../packages/plugin-sdk/chat-view'
import type { PluginChatViewListEntry } from '../../../../shared/plugins/plugin-chat-view'
import type { ChatViewProps } from './chat-view-contract'

const mocks = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  liveAgent: null as string | null,
  calls: [] as string[],
  importView: vi.fn()
}))

vi.mock('@/store', () => ({
  useAppStore: (selector: (state: unknown) => unknown) => selector({ settings: mocks.settings })
}))
vi.mock('@/lib/structured-agent-session-launch-label', () => ({
  structuredAgentLabel: (agent: string, host?: string) => `${agent} on ${host}`
}))
vi.mock('./ChatSlotStatusSurface', () => ({
  ChatSlotStatusSurface: (props: { state: string }) => <div data-testid={props.state} />,
  ChatRollbackNotice: () => null
}))
vi.mock('../chat/session/use-live-chat-agent', () => ({
  useLiveChatAgent: (_session: string, _target: unknown, tabAgent: string) =>
    mocks.liveAgent ?? tabAgent
}))
vi.mock('../chat/chat-view-entry', () => ({
  chatViewModule: { contract: 1, ChatView: () => <div data-testid="built-in" /> }
}))
vi.mock('../chat-view-kit/chat-view-kit', () => ({}))
vi.mock('../chat-view-kit/ChatViewHeader', () => ({ ChatViewHeader: () => null }))
vi.mock('../chat-view-kit/ChatViewComposer', () => ({ ChatViewComposer: () => null }))
vi.mock('../chat-view-kit/ChatViewKitProvider', () => ({
  ChatViewKitProvider: ({
    View,
    sessionId
  }: ChatViewProps & { View: ComponentType<PluginChatViewProps> }) => (
    <View sessionId={sessionId} agent={{ id: '', name: '', fromPlugin: false }} isVisible />
  )
}))
vi.mock('./plugin-chat-view-import', () => ({ importPluginChatViewModule: mocks.importView }))

const AGENT = 'pi-bolt-p0123456789'
const KEY = 'lab.pibolt/board'

const ENTRY: PluginChatViewListEntry = {
  viewKey: KEY,
  pluginKey: 'lab.pibolt',
  pluginName: 'Pi-Bolt',
  viewId: 'board',
  title: 'Board',
  defaultFor: [AGENT],
  state: 'ready',
  kitMajor: 1,
  view: {
    viewKey: KEY,
    pluginKey: 'lab.pibolt',
    title: 'Board',
    fingerprint: 'sha256-1',
    contentHash: 'abc',
    entryUrl: 'quirky-plugin-view://abc/view/index.mjs',
    requires: [],
    defaultFor: [AGENT]
  }
}

let views: PluginChatViewListEntry[]
let unreadable = false
let announce: () => void
let crash = false

function PluginView(): React.JSX.Element {
  if (crash) {
    throw new Error('the view broke')
  }
  return <div data-testid="plugin-view" />
}

async function open(props: Partial<ChatViewProps> & { surface?: 'tab' | 'avatar' } = {}) {
  const { ChatViewSlot } = await import('./ChatViewSlot')
  const slot = (): React.JSX.Element => (
    <ChatViewSlot
      surface="tab"
      tabId="tab-1"
      sessionId="session-1"
      target={{ kind: 'local' }}
      agent={AGENT}
      isVisible
      isFocusedGroup
      {...props}
    />
  )
  const rendered = render(slot())
  return { ...rendered, again: () => rendered.rerender(slot()) }
}

const root = (): HTMLElement => document.querySelector('[data-chat-view-surface]')!

beforeEach(() => {
  vi.resetModules()
  localStorage.clear()
  views = [ENTRY]
  crash = false
  unreadable = false
  mocks.settings = {}
  mocks.liveAgent = null
  mocks.calls = []
  mocks.importView.mockReset().mockImplementation(async () => {
    mocks.calls.push('import')
    return { chatViewKit: 1, ChatView: PluginView }
  })
  Reflect.set(window, 'api', {
    plugins: {
      chatViews: async () => {
        if (unreadable) {
          throw new Error('the list broke')
        }
        return views
      },
      onChatViewsChanged: (listener: () => void) => {
        announce = listener
        return () => {}
      },
      setMountedChatViews: async (mounted: { viewKey: string }[]) => {
        mocks.calls.push(`mounted:${mounted.map((view) => view.viewKey).join()}`)
      },
      turnOnChatView: vi.fn()
    }
  })
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  Reflect.deleteProperty(window, 'api')
})

describe('a chat slot with a plugin view', () => {
  it('tells main the view is mounted before running it, and marks the chat root', async () => {
    const chat = await open()

    await screen.findByTestId('plugin-view')
    expect(mocks.calls).toEqual([`mounted:${KEY}`, 'import'])
    expect(root().dataset.pluginChatView).toBe(KEY)
    expect(screen.getByTestId('plugin-view').closest('[data-native-chat-root="true"]')).toBe(
      screen.getByTestId('plugin-view').closest('[data-chat-view]')
    )
    expect(screen.getByRole('button', { name: 'View: Board' })).toBeTruthy()

    chat.unmount()
    await waitFor(() => expect(mocks.calls.at(-1)).toBe('mounted:'))
  })

  it('moves a chat to the built-in view and back from the View menu', async () => {
    await open()
    await screen.findByTestId('plugin-view')

    fireEvent.keyDown(screen.getByRole('button', { name: 'View: Board' }), { key: 'Enter' })
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Built-in, for this chat' }))

    await screen.findByTestId('built-in')
    expect(screen.queryByTestId('plugin-view')).toBeNull()
    expect(screen.getByRole('button', { name: 'View: Built-in' })).toBeTruthy()
    expect(mocks.calls.at(-1)).toBe('mounted:')
  })

  it('hands a crashed view’s chat to the built-in view, and runs it again on retry', async () => {
    crash = true
    await open()

    await screen.findByTestId('built-in')
    expect(screen.getByRole('status').textContent).toContain('Pi-Bolt’s chat view stopped working')

    crash = false
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await screen.findByTestId('plugin-view')
  })

  it('gives a view that never finishes loading ten seconds, and imports it again on retry', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const late = Promise.withResolvers<unknown>()
      mocks.importView.mockReturnValueOnce(late.promise)
      await open()
      await vi.waitFor(() => expect(mocks.importView).toHaveBeenCalledOnce(), 5_000)

      await act(() => vi.advanceTimersByTimeAsync(10_000))
      expect(screen.getByTestId('built-in')).toBeTruthy()
      expect(screen.getByRole('status').textContent).toContain('Pi-Bolt')
      fireEvent.click(screen.getByRole('button', { name: 'Details' }))
      expect(screen.getByRole('status').textContent).toContain('did not finish loading')

      await act(async () => late.resolve({ chatViewKit: 1, ChatView: PluginView }))
      expect(screen.queryByTestId('plugin-view')).toBeNull()
    } finally {
      vi.useRealTimers()
    }

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await screen.findByTestId('plugin-view')
    expect(mocks.importView).toHaveBeenLastCalledWith(
      'quirky-plugin-view://abc/view/index.mjs?attempt=1'
    )
  })

  it('drops to the built-in view when the plugin is turned off while its view is open', async () => {
    await open({ agent: 'claude' })
    await screen.findByTestId('built-in')
    mocks.settings = { chatViewByAgent: { claude: KEY } }
    cleanup()
    await open({ agent: 'claude' })
    await screen.findByTestId('plugin-view')

    const { state: _state, ...entry } = ENTRY
    views = [{ ...entry, state: 'unavailable', reason: 'plugin-off' }]
    await act(async () => announce())

    await screen.findByTestId('built-in')
    expect(screen.getByRole('status').textContent).toContain('The Pi-Bolt plugin is off')
    expect(mocks.calls.at(-1)).toBe('mounted:')
  })

  it('switches views when the chat switches agents', async () => {
    const chat = await open()
    await screen.findByTestId('plugin-view')

    mocks.liveAgent = 'claude'
    chat.again()

    await screen.findByTestId('built-in')
  })

  it('names the agent in the View menu as the chat’s own host does', async () => {
    await open({ target: { kind: 'environment', environmentId: 'paired-1' } })
    await screen.findByTestId('plugin-view')

    fireEvent.keyDown(screen.getByRole('button', { name: 'View: Board' }), { key: 'Enter' })

    expect(
      await screen.findByRole('menuitem', {
        name: `Choose for all ${AGENT} on runtime:paired-1 chats…`
      })
    ).toBeTruthy()
  })

  it('never draws Avatar with a plugin view', async () => {
    mocks.settings = { chatViewByAgent: { [AGENT]: KEY } }
    await open({ surface: 'avatar' })

    await screen.findByTestId('built-in')
    expect(mocks.importView).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: /^View:/ })).toBeNull()
  })
})

const noticeText = (): string => screen.getByRole('status').textContent ?? ''

async function refresh(): Promise<void> {
  await act(async () => announce())
}

describe('a chosen view that is gone', () => {
  it('says so for an agent setting nothing can name, and follows no other view', async () => {
    mocks.settings = { chatViewByAgent: { [AGENT]: 'lab.gone/board' } }
    await open()

    await screen.findByTestId('built-in')
    expect((await screen.findByRole('status')).textContent).toContain(
      'The chosen view is no longer installed, so this chat uses the built-in view.'
    )
    expect(mocks.importView).not.toHaveBeenCalled()
  })

  it('names a removed plugin, can be dismissed, and returns with a reinstall', async () => {
    mocks.settings = { chatViewByAgent: { claude: KEY } }
    await open({ agent: 'claude' })
    await screen.findByTestId('plugin-view')

    views = []
    await refresh()

    await screen.findByTestId('built-in')
    expect(noticeText()).toContain('Pi-Bolt’s view is no longer installed')
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByRole('status')).toBeNull()

    views = [ENTRY]
    await refresh()
    await screen.findByTestId('plugin-view')

    views = []
    await refresh()
    expect(noticeText()).toContain('Pi-Bolt’s view is no longer installed')
  })

  it('drops the notice once another view is chosen', async () => {
    mocks.settings = { chatViewByAgent: { claude: 'lab.gone/board' } }
    const chat = await open({ agent: 'claude' })
    await screen.findByRole('status')

    mocks.settings = { chatViewByAgent: { claude: KEY } }
    chat.again()

    await screen.findByTestId('plugin-view')
    expect(screen.queryByRole('status')).toBeNull()
  })
})

describe('a list of views that cannot be read', () => {
  it('unmounts the view after a failed refresh, and restores it on Try again', async () => {
    await open()
    await screen.findByTestId('plugin-view')

    unreadable = true
    await refresh()

    await screen.findByTestId('built-in')
    expect(screen.queryByTestId('plugin-view')).toBeNull()
    expect(noticeText()).toContain(
      'Pi-Bolt’s view couldn’t be checked, so this chat uses the built-in view.'
    )
    expect(mocks.calls.at(-1)).toBe('mounted:')

    unreadable = false
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))

    await screen.findByTestId('plugin-view')
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('says so when the first read fails, and reads again by itself', async () => {
    unreadable = true
    await open()

    await screen.findByTestId('built-in')
    expect((await screen.findByRole('status')).textContent).toContain(
      'Chat views couldn’t be checked, so this chat uses the built-in view.'
    )

    unreadable = false
    await screen.findByTestId('plugin-view', {}, { timeout: 3000 })
  })
})

const RECOVERY_TEXT = 'Quirky is in plugin recovery mode, so chats use the built-in view.'
const CHOICES_KEY = 'quirky.chat.pluginViewChoice.v1'

describe('a chat in plugin recovery mode', () => {
  it('says so once, keeps the choice, and does not read the list again', async () => {
    mocks.settings = { chatViewByAgent: { claude: KEY } }
    views = []
    const chatViews = vi.fn(async () => views)
    Object.assign(window.api.plugins, { chatViews, chatViewsInRecovery: async () => true })
    const chat = await open({ agent: 'claude' })

    await screen.findByTestId('built-in')
    expect((await screen.findByRole('status')).textContent).toContain(RECOVERY_TEXT)
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    chat.unmount()
    await open({ agent: 'claude', sessionId: 'session-2' })
    await screen.findByTestId('built-in')

    expect(screen.queryByRole('status')).toBeNull()
    expect(chatViews).toHaveBeenCalledTimes(1)
    expect(mocks.settings).toEqual({ chatViewByAgent: { claude: KEY } })
  })
})

describe('a chat’s own choice of a view that is gone', () => {
  it('can be changed to the built-in view when no view is left', async () => {
    localStorage.setItem(CHOICES_KEY, JSON.stringify([['session-1', KEY]]))
    views = []
    await open({ agent: 'claude' })
    await screen.findByRole('status')

    fireEvent.keyDown(screen.getByRole('button', { name: 'View: Built-in' }), { key: 'Enter' })
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Built-in, for this chat' }))

    await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
    expect(localStorage.getItem(CHOICES_KEY)).toContain('builtin')
  })
})
