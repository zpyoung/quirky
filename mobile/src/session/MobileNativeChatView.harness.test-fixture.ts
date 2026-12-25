import { createElement, type ContextType, type ReactElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, vi } from 'vitest'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import { MobileNativeChatItemSourceContext } from './mobile-native-chat-item-read'
import { MobileNativeChatView } from './MobileNativeChatView'
import {
  scrollToEnd,
  scrollToOffset,
  pageScroller
} from './MobileNativeChatView.render-stubs.test-fixture'

// The view suites share these: a suite that imports this file gets them, and adds only its own.
vi.mock('react-native', async () => {
  const stubs = await import('./MobileNativeChatView.render-stubs.test-fixture')
  return stubs.reactNativeStub()
})
vi.mock('./MobileNativeChatMessage', () => ({ MobileNativeChatMessage: 'ChatMessage' }))
vi.mock('./MobileNativeChatLiveLine', () => ({ MobileNativeChatLiveLine: 'LiveStatus' }))
vi.mock('./MobileNativeChatAsk', () => ({ MobileNativeChatAsk: 'ChatAsk' }))
vi.mock('./MobileNativeChatPermission', () => ({ MobileNativeChatPermission: 'ChatPermission' }))
vi.mock('./MobileNativeChatQuestion', () => ({ MobileNativeChatQuestion: 'ChatQuestion' }))
vi.mock('../components/ActionSheetModal', () => ({ ActionSheetModal: 'ActionSheetModal' }))
vi.mock('./MobileNativeChatComposer', async () => {
  const { composerStub } = await import('./MobileNativeChatView.render-stubs.test-fixture')
  return composerStub()
})

export type Overrides = {
  agent?: string
  messages?: Parameters<typeof MobileNativeChatView>[0]['messages']
  folded?: Parameters<typeof MobileNativeChatView>[0]['folded']
  streaming?: string | null
  sendErrorMessage?: string | null
  onSendError?: (message: string) => void
  onClearSendError?: () => void
  inputLockReason?: 'disconnected' | 'waiting' | null
  onSend?: (text: string) => Promise<boolean>
  pending?: Parameters<typeof MobileNativeChatView>[0]['pending']
  turnJournal?: Parameters<typeof MobileNativeChatView>[0]['turnJournal']
  structuredActivityUi?: boolean
  turnIndicator?: Parameters<typeof MobileNativeChatView>[0]['turnIndicator']
  agentWorking?: boolean
  canStop?: boolean
  ask?: Parameters<typeof MobileNativeChatView>[0]['ask']
  question?: Parameters<typeof MobileNativeChatView>[0]['question']
  permission?: Parameters<typeof MobileNativeChatView>[0]['permission']
  sendSurfaceId?: string
  keyboardInset?: number
  hasMore?: boolean
  onLoadEarlier?: () => void
  status?: Parameters<typeof MobileNativeChatView>[0]['status']
  error?: string
  readFailedFinally?: boolean
  actionablePromptIds?: readonly string[]
  peerSession?: Parameters<typeof MobileNativeChatView>[0]['peerSession']
  composerText?: string
  captureDraftClear?: Parameters<typeof MobileNativeChatView>[0]['captureDraftClear']
  structuredComposer?: Parameters<typeof MobileNativeChatView>[0]['structuredComposer']
  itemSource?: ContextType<typeof MobileNativeChatItemSourceContext>
  agentUnavailable?: Parameters<typeof MobileNativeChatView>[0]['agentUnavailable']
}

export function assistantTurn(id: string, text: string): NativeChatMessage {
  return { id, role: 'assistant', blocks: [{ type: 'text', text }], timestamp: 0, source: 'hook' }
}

function chatViewElement({
  itemSource = null,
  ...overrides
}: Overrides): ReturnType<typeof createElement> {
  const view = createElement(MobileNativeChatView, {
    messages: [],
    folded: [],
    status: 'ready',
    streaming: null,
    onSend: vi.fn().mockResolvedValue(true),
    sendSurfaceId: 'tab-a',
    getSendCompletionGeneration: () => 0,
    getComposerEditGeneration: () => 0,
    captureDraftClear: () => () => {},
    pending: [],
    composerText: '',
    onComposerTextChange: vi.fn(),
    ...overrides
  })
  return createElement(MobileNativeChatItemSourceContext.Provider, { value: itemSource }, view)
}

let renderer: ReactTestRenderer | null = null

// Stubs the frame clock and tears down the mounted view; call once at the top of a test file.
export function installChatViewHooks(): void {
  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
      setTimeout(() => callback(0), 0)
    )
    vi.stubGlobal('cancelAnimationFrame', (handle: ReturnType<typeof setTimeout>) =>
      clearTimeout(handle)
    )
  })

  afterEach(() => {
    vi.useRealTimers()
    act(() => renderer?.unmount())
    renderer = null
    scrollToEnd.mockReset()
    scrollToOffset.mockReset()
    Object.assign(pageScroller, { scrollTop: 0, scrollHeight: 0, clientHeight: 500 })
    pageScroller.style.overflowAnchor = ''
    vi.unstubAllGlobals()
  })
}

export function root(): ReactTestInstance {
  return renderer!.root
}

// Mocked react-native components are string tags that ReactTestInstance's ElementType omits.
export function hostType(node: ReactTestInstance): unknown {
  return node.type
}

export async function render(overrides: Overrides = {}): Promise<void> {
  await act(async () => {
    renderer = create(chatViewElement(overrides))
  })
}

export async function update(overrides: Overrides = {}): Promise<void> {
  await act(async () => {
    renderer?.update(chatViewElement(overrides))
  })
}

// Ids of the rows the list is currently rendering.
export function listIds(): string[] {
  return (list().props.data as { id: string }[]).map((row) => row.id)
}

export function list(): ReactTestInstance {
  return renderer!.root.find((node) => hostType(node) === 'FlatList')
}

export function renderedRow(id: string): ReactElement<Record<string, unknown>> {
  const listNode = list()
  const data = listNode.props.data as NativeChatMessage[]
  const index = data.findIndex((row) => row.id === id)
  return listNode.props.renderItem({ item: data[index], index })
}

export function hosts(type: string): ReactTestInstance[] {
  return root().findAll((node) => hostType(node) === type)
}

export function labelled(label: string): ReactTestInstance[] {
  return root().findAll((node) => node.props.accessibilityLabel === label)
}

export async function advance(ms: number): Promise<void> {
  await act(async () => {
    vi.advanceTimersByTime(ms)
  })
}

export async function runPendingTimers(): Promise<void> {
  await act(async () => {
    vi.runOnlyPendingTimers()
  })
}

export function banners(): ReactTestInstance[] {
  return renderer!.root.findAll((node) => node.props.accessibilityRole === 'alert')
}

export function composer(): ReactTestInstance {
  return renderer!.root.find((node) => hostType(node) === 'Composer')
}

export function bannerText(): string {
  const [alert, ...rest] = banners()
  expect(rest).toHaveLength(0)
  return alert
    .findAll((node) => hostType(node) === 'Text')
    .map((node) => node.props.children)
    .join('')
}

export async function pressSend(): Promise<void> {
  await act(async () => {
    await composer().props.onPress()
  })
}

/** What the list reports from a scroll, drag or momentum event, in a 500-tall viewport. */
export function scrollEvent(y: number, contentHeight: number) {
  return {
    nativeEvent: {
      contentOffset: { y },
      contentSize: { height: contentHeight },
      layoutMeasurement: { height: 500 }
    }
  }
}

export async function scrollAwayFromTail(): Promise<void> {
  await act(async () => {
    list().props.onScrollBeginDrag?.({})
    list().props.onScroll(scrollEvent(200, 1_200))
  })
}

// re-exported from the source: vi.mock above makes this file's own imports dynamic, so a local re-export reads undefined
export {
  scrollToEnd,
  scrollToOffset,
  platform,
  pageScroller
} from './MobileNativeChatView.render-stubs.test-fixture'
