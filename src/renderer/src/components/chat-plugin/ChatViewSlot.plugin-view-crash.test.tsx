// @vitest-environment happy-dom

import { EditorView } from '@codemirror/view'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Suspense, use, useSyncExternalStore } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmationDialogProvider } from '@/components/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import type * as StructuredClient from '@/runtime/structured-agent-session-client'
import type { PluginChatViewListEntry } from '../../../../shared/plugins/plugin-chat-view'
import { ChatComposer, ChatTimeline } from '../chat-view-kit/chat-view-kit'
import {
  clearNativeChatComposerDraftsForTests,
  readNativeChatComposerDraft,
  structuredAgentSessionDraftScopeKey
} from '../native-chat/native-chat-composer-draft-store'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '../native-chat/native-chat-composer-draft-storage'
import { readChatReadingPosition } from '../native-chat/native-chat-reading-position-store'
import { resetStructuredAgentSessionReadOwnersForTests } from '../native-chat/structured-agent-session-read-owner'
import {
  fakeHost,
  journalRow,
  replyRow,
  userRow
} from '../native-chat/use-structured-agent-session-fake-host.test-support'
import { ChatViewSlot } from './ChatViewSlot'

const mocks = vi.hoisted(() => ({ importView: vi.fn() }))

vi.mock('@/runtime/structured-agent-session-client', async (importOriginal) => {
  const actual = await importOriginal<typeof StructuredClient>()
  const fake = await import('../native-chat/use-structured-agent-session-fake-host.test-support')
  return { ...actual, ...fake.fakeStructuredSessionClient() }
})
vi.mock('@/runtime/runtime-rpc-subscribe', () => ({
  subscribeRuntimeRpc: async () => ({ unsubscribe: () => {} })
}))
vi.mock('@/lib/react-error-boundary-reporting', () => ({
  reportReactErrorBoundaryCrash: vi.fn()
}))
// The browser loads a view from its scheme; everything the view then draws with is real.
vi.mock('./plugin-chat-view-import', () => ({ importPluginChatViewModule: mocks.importView }))

const SESSION = 'crash-1'
const KEY = 'lab.pibolt/board'
const SCROLL = '[data-native-chat-scroll]'
const ROW_HEIGHT = 100

const ENTRY: PluginChatViewListEntry = {
  viewKey: KEY,
  pluginKey: 'lab.pibolt',
  pluginName: 'Pi-Bolt',
  viewId: 'board',
  title: 'Board',
  defaultFor: ['codex'],
  state: 'ready',
  kitMajor: 1,
  view: {
    viewKey: KEY,
    pluginKey: 'lab.pibolt',
    title: 'Board',
    fingerprint: 'sha256-1',
    contentHash: 'abc',
    entryUrl: 'quirky-plugin-view://abc/view/index.mjs',
    requires: [
      '@quirky/plugin-sdk/chat-view#ChatComposer',
      '@quirky/plugin-sdk/chat-view#ChatTimeline'
    ],
    defaultFor: ['codex']
  }
}

/** What the view does: draw, throw, wait for good, or wait inside a `Suspense` of its own. */
type ViewMood = 'draws' | 'broken' | 'waits' | 'waits-inside'

let mood: ViewMood = 'draws'
const viewListeners = new Set<() => void>()
const NEVER = new Promise<never>(() => {})

function setViewMood(next: ViewMood): void {
  mood = next
  viewListeners.forEach((listener) => listener())
}

function Unfinished(): React.JSX.Element {
  return use(NEVER)
}

function PluginView(): React.JSX.Element {
  const now = useSyncExternalStore(
    (listener) => {
      viewListeners.add(listener)
      return () => viewListeners.delete(listener)
    },
    () => mood
  )
  if (now === 'broken') {
    throw new Error('the view broke')
  }
  if (now === 'waits') {
    use(NEVER)
  }
  return (
    <>
      <ChatTimeline />
      <ChatComposer />
      {now === 'waits-inside' ? (
        <Suspense fallback={<p>the view’s own loading</p>}>
          <Unfinished />
        </Suspense>
      ) : null}
    </>
  )
}

/** happy-dom lays nothing out, so each row of a transcript is given a fixed height. */
function layOutTranscripts(): () => void {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const scroller = this.closest(SCROLL)
    const row = this.closest('[data-chat-reply-item]')
    if (!scroller || !row) {
      return new DOMRect(0, 0, 500, 200)
    }
    const index = [...scroller.querySelectorAll('[data-chat-reply-item]')].indexOf(row)
    return new DOMRect(0, index * ROW_HEIGHT - scroller.scrollTop, 500, ROW_HEIGHT)
  })
  for (const [name, size] of [
    ['scrollHeight', 1000],
    ['clientHeight', 200]
  ] as const) {
    Object.defineProperty(HTMLElement.prototype, name, {
      configurable: true,
      get(this: HTMLElement) {
        return this.matches(SCROLL) ? size : 0
      }
    })
  }
  return () => {
    Reflect.deleteProperty(HTMLElement.prototype, 'scrollHeight')
    Reflect.deleteProperty(HTMLElement.prototype, 'clientHeight')
  }
}

const RUNNING = { turnId: 'turn-4', state: 'running', userItemId: 'u4' } as const

const JOURNAL = [
  ...[1, 2, 3].flatMap((turn) => [
    userRow(`u${turn}`, turn * 10, `question ${turn}`),
    replyRow(`a${turn}`, turn * 10 + 1, `answer ${turn}`),
    journalRow(`turn-${turn}`, turn * 10 + 2, {
      kind: 'turn',
      turnId: `turn-${turn}`,
      state: 'completed',
      userItemId: `u${turn}`
    })
  ]),
  userRow('u4', 40, 'question 4'),
  journalRow('turn-4', 41, { kind: 'turn', ...RUNNING }),
  replyRow('a4', 42, 'still on it')
]

function chatRoot(): HTMLElement {
  const root = document.querySelector<HTMLElement>('[data-native-chat-root="true"]')
  if (!root) {
    throw new Error('no chat is drawn')
  }
  return root
}

function scroller(): HTMLElement {
  const element = chatRoot().querySelector<HTMLElement>(SCROLL)
  if (!element) {
    throw new Error('no transcript is drawn')
  }
  return element
}

function editor(): EditorView {
  const content = chatRoot().querySelector<HTMLElement>('.cm-content')
  const view = content ? EditorView.findFromDOM(content) : null
  if (!view) {
    throw new Error('no composer is drawn')
  }
  return view
}

const stopButton = (): HTMLElement | null => {
  const composer = chatRoot().querySelector<HTMLElement>('[data-composer-mode]')
  return composer ? within(composer).queryByRole('button', { name: 'Stop' }) : null
}

let unreadable = false
// The window subscribes once, so the first listener is the one every test drives.
let viewsChanged = (): void => {}

function offerViews(): void {
  const plugins = {
    chatViews: async () => {
      if (unreadable) {
        throw new Error('the list broke')
      }
      return [ENTRY]
    },
    onChatViewsChanged: (listener: () => void) => {
      viewsChanged = listener
      return () => {}
    },
    setMountedChatViews: async () => {}
  }
  const bridge = window.api
  Object.defineProperty(window, 'api', {
    configurable: true,
    // An object, as the preload bridge is; the stand-in itself is a function.
    value: new Proxy(
      {},
      {
        has: (_target, key) => key === 'plugins' || Reflect.has(bridge, key),
        get: (_target, key) => (key === 'plugins' ? plugins : Reflect.get(bridge, key))
      }
    )
  })
}

let restoreLayout: () => void

beforeEach(() => {
  mood = 'draws'
  unreadable = false
  localStorage.clear()
  setNativeChatComposerDraftStorageForTests(createMemoryNativeChatComposerDraftStorage())
  restoreLayout = layOutTranscripts()
  mocks.importView.mockResolvedValue({ chatViewKit: 1, ChatView: PluginView })
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  fakeHost.start({
    items: JOURNAL,
    page: { working: true, latestTurn: { itemId: 'turn-4', observedAt: 1, turn: RUNNING } }
  })
  // The fake host supplies `window.api`; the plugin calls are added beside its own.
  offerViews()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  restoreLayout()
  vi.restoreAllMocks()
  resetStructuredAgentSessionReadOwnersForTests()
  clearNativeChatComposerDraftsForTests()
  Reflect.deleteProperty(window, 'api')
})

describe('a plugin view that crashes', () => {
  it('leaves the draft, the reading position and the running turn to the built-in Chat', async () => {
    render(
      <TooltipProvider>
        <ConfirmationDialogProvider>
          <ChatViewSlot
            surface="tab"
            tabId="tab-1"
            sessionId={SESSION}
            target={{ kind: 'local' }}
            agent="codex"
            isVisible
            isFocusedGroup
          />
        </ConfirmationDialogProvider>
      </TooltipProvider>
    )
    const root = () => document.querySelector<HTMLElement>('[data-chat-view-surface]')!
    await waitFor(() => expect(root().dataset.pluginChatView).toBe(KEY))
    await screen.findByText('still on it')
    await waitFor(() => expect(stopButton()).not.toBeNull())

    act(() => {
      editor().dispatch({
        changes: { from: 0, insert: 'Try the clock fix' },
        userEvent: 'input.type'
      })
    })
    act(() => {
      scroller().scrollTop = 250
      fireEvent.scroll(scroller())
    })
    const position = readChatReadingPosition(SESSION)
    expect(position).toEqual({ atBottom: false, anchorItemId: expect.any(String), offsetPx: -50 })
    const pluginTranscript = scroller()

    act(() => setViewMood('broken'))

    await waitFor(() => expect(root().dataset.pluginChatView).toBeUndefined())
    await screen.findByText('still on it')
    expect(screen.getByText(/Pi-Bolt’s chat view stopped working/)).toBeTruthy()
    await waitFor(() => expect(scroller().scrollTop).toBe(250))
    expect(scroller()).not.toBe(pluginTranscript)
    expect(readChatReadingPosition(SESSION)).toEqual(position)
    expect(editor().state.doc.toString()).toBe('Try the clock fix')
    expect(readNativeChatComposerDraft(structuredAgentSessionDraftScopeKey(SESSION)).text).toBe(
      'Try the clock fix'
    )
    expect(chatRoot().dataset.nativeChatWorking).toBe('true')
    await waitFor(() => expect(stopButton()).not.toBeNull())
    expect(fakeHost.calls('agentSession.cancel')).toEqual([])
  })
})

describe('a plugin view that can no longer be checked', () => {
  it('leaves the draft and the running turn to the built-in Chat', async () => {
    render(
      <TooltipProvider>
        <ConfirmationDialogProvider>
          <ChatViewSlot
            surface="tab"
            tabId="tab-2"
            sessionId="unchecked-1"
            target={{ kind: 'local' }}
            agent="codex"
            isVisible
            isFocusedGroup
          />
        </ConfirmationDialogProvider>
      </TooltipProvider>
    )
    const root = () => document.querySelector<HTMLElement>('[data-chat-view-surface]')!
    await waitFor(() => expect(root().dataset.pluginChatView).toBe(KEY))
    await screen.findByText('still on it')
    await waitFor(() => expect(stopButton()).not.toBeNull())
    act(() => {
      editor().dispatch({
        changes: { from: 0, insert: 'Try the clock fix' },
        userEvent: 'input.type'
      })
    })

    unreadable = true
    await act(async () => viewsChanged())

    await waitFor(() => expect(root().dataset.pluginChatView).toBeUndefined())
    await screen.findByText('still on it')
    expect(screen.getByText(/Pi-Bolt’s view couldn’t be checked/)).toBeTruthy()
    expect(editor().state.doc.toString()).toBe('Try the clock fix')
    await waitFor(() => expect(stopButton()).not.toBeNull())
    expect(fakeHost.calls('agentSession.cancel')).toEqual([])
  })
})

function openChat(sessionId: string): void {
  render(
    <TooltipProvider>
      <ConfirmationDialogProvider>
        <ChatViewSlot
          surface="tab"
          tabId={sessionId}
          sessionId={sessionId}
          target={{ kind: 'local' }}
          agent="codex"
          isVisible
          isFocusedGroup
        />
      </ConfirmationDialogProvider>
    </TooltipProvider>
  )
}

const slotRoot = (): HTMLElement => document.querySelector('[data-chat-view-surface]')!
const viewIsWaiting = (): HTMLElement | null =>
  document.querySelector('[data-chat-view] [data-chat-slot-status="loading"]')

function fakeClock(): void {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
}

async function pass(ms: number): Promise<void> {
  await act(() => vi.advanceTimersByTimeAsync(ms))
}

describe('a plugin view that keeps the chat waiting', () => {
  it('is given ten seconds for its first drawing, then the built-in view takes the chat', async () => {
    mood = 'waits'
    fakeClock()
    openChat('wait-first')
    await vi.waitFor(() => expect(viewIsWaiting()).not.toBeNull(), { timeout: 5_000 })
    await vi.waitFor(() => expect(fakeHost.subscribed()).toBe(true))
    await act(async () => {})

    await pass(9_000)
    expect(slotRoot().dataset.pluginChatView).toBe(KEY)
    await pass(1_000)

    expect(slotRoot().dataset.pluginChatView).toBeUndefined()
    vi.useRealTimers()
    await screen.findByText('still on it')
    expect(screen.getByText(/Pi-Bolt’s chat view stopped working/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Details' }))
    expect(screen.getByText('The view kept the chat waiting for 10 seconds')).toBeTruthy()

    mood = 'draws'
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(slotRoot().dataset.pluginChatView).toBe(KEY))
    await screen.findByText('still on it')
    expect(viewIsWaiting()).toBeNull()
  })

  it('hands over an open chat that starts waiting, and keeps the draft', async () => {
    openChat('wait-later')
    await screen.findByText('still on it')
    act(() => {
      editor().dispatch({
        changes: { from: 0, insert: 'Try the clock fix' },
        userEvent: 'input.type'
      })
    })

    fakeClock()
    act(() => setViewMood('waits'))
    await pass(10_000)

    expect(slotRoot().dataset.pluginChatView).toBeUndefined()
    vi.useRealTimers()
    await screen.findByText('still on it')
    expect(editor().state.doc.toString()).toBe('Try the clock fix')
    expect(fakeHost.calls('agentSession.cancel')).toEqual([])
  })

  it('does not count the time Quirky takes to read the chat', async () => {
    fakeHost.start({
      items: JOURNAL,
      answer: (method) => (method === 'agentSession.history' ? NEVER : undefined)
    })
    offerViews()
    mood = 'waits'
    fakeClock()
    openChat('wait-reading')
    await vi.waitFor(() => expect(viewIsWaiting()).not.toBeNull())

    await pass(60_000)

    expect(slotRoot().dataset.pluginChatView).toBe(KEY)
  })

  it('leaves a view alone that waits inside a Suspense of its own', async () => {
    openChat('wait-inside')
    await screen.findByText('still on it')

    fakeClock()
    act(() => setViewMood('waits-inside'))
    await pass(60_000)

    expect(screen.getByText('the view’s own loading')).toBeTruthy()
    expect(slotRoot().dataset.pluginChatView).toBe(KEY)
  })
})
