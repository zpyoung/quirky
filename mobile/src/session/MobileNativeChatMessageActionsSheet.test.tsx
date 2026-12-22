import { createElement } from 'react'
import { act, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import { MobileNativeChatMessageActionsSheet } from './MobileNativeChatMessageActionsSheet'
import { mountTree } from '../test-support/mounted-react'
import { chatMessage, hostNodes, proseMessage } from './mobile-native-chat-message-row.test-fixture'

const { writeText, alert } = vi.hoisted(() => ({ writeText: vi.fn(), alert: vi.fn() }))
vi.mock('react-native', async () =>
  (await import('../test-support/native-module-stubs')).reactNativeStub({
    Alert: { alert },
    Platform: { OS: 'android' }
  })
)
vi.mock('react-native-safe-area-context', async () =>
  (await import('../test-support/native-module-stubs')).safeAreaStub({ top: 24, bottom: 16 })
)
vi.mock('../platform/clipboard', () => ({ useClipboardWriter: () => ({ writeText }) }))
// Keep the real drawer lifecycle; only native animation completion is driven by the test.
vi.mock('../components/mounted-bottom-drawer', () => ({ MountedBottomDrawer: 'MountedDrawer' }))

const message = proseMessage('assistant', 'First words', { id: 'reply' })

describe('message selection actions', () => {
  let renderer: ReactTestRenderer
  const onClose = vi.fn()
  const nodes = (type: string) => hostNodes(renderer.root, type)
  const element = (value: NativeChatMessage) =>
    createElement(MobileNativeChatMessageActionsSheet, { message: value, onClose })
  const render = (value = message) => {
    renderer = mountTree(element(value))
  }
  const pressAction = (index: number) => act(() => nodes('Pressable')[index]!.props.onPress())
  const finishClosing = () => act(() => nodes('MountedDrawer')[0]!.props.onHidden())

  beforeEach(() => {
    vi.clearAllMocks()
    writeText.mockResolvedValue(undefined)
  })

  it('waits for drawer removal, then selects a stable snapshot while the reply streams', () => {
    render()
    act(() =>
      renderer.update(
        element(proseMessage('assistant', 'First words plus streamed text', { id: 'reply' }))
      )
    )
    pressAction(1)
    expect(nodes('MountedDrawer')[0]!.props.visible).toBe(false)
    expect(nodes('Modal')).toHaveLength(0)
    expect(onClose).not.toHaveBeenCalled()
    finishClosing()
    expect(nodes('MountedDrawer')).toHaveLength(0)
    expect(nodes('Modal')).toHaveLength(1)
    const selected = nodes('Text').find((node) => node.props.selectable)
    expect(selected?.props.children).toBe('First words')
    act(() => nodes('Modal')[0]!.props.onRequestClose())
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('closes selection with the accessible close button', () => {
    render()
    pressAction(1)
    finishClosing()
    const close = nodes('Pressable').find((node) => node.props.accessibilityLabel === 'Close')
    expect(close?.props.accessibilityRole).toBe('button')
    act(() => close!.props.onPress())
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('copies prose and dismisses only after the drawer closes', () => {
    render()
    pressAction(0)
    expect(writeText).toHaveBeenCalledWith('First words')
    expect(onClose).not.toHaveBeenCalled()
    finishClosing()
    expect(onClose).toHaveBeenCalledOnce()
    expect(nodes('Modal')).toHaveLength(0)
  })

  it.each([
    [
      'user',
      'Please repair:\n::quirky-visual{file="usage.html"}\nKeep this.',
      'Please repair:\n::quirky-visual{file="usage.html"}\nKeep this.'
    ],
    ['user', '::quirky-visual{file="usage.html"}', '::quirky-visual{file="usage.html"}'],
    ['assistant', 'Chart:\n::quirky-visual{file="usage.html"}\nDone.', 'Chart:\nDone.'],
    [
      'assistant',
      '```text\n::quirky-visual{file="example.html"}\n```',
      '```text\n::quirky-visual{file="example.html"}\n```'
    ]
  ] as const)('copies the %s source %j through Android message actions', (role, text, expected) => {
    render(proseMessage(role, text, { id: 'reply' }))
    expect(nodes('Pressable').map((node) => node.props.disabled)).toEqual([undefined, undefined])
    pressAction(0)
    expect(writeText.mock.calls).toEqual([[expected]])
    expect(onClose).not.toHaveBeenCalled()
    finishClosing()
    expect(onClose).toHaveBeenCalledOnce()
    expect(nodes('Modal')).toHaveLength(0)
  })

  it('surfaces clipboard rejection', async () => {
    writeText.mockRejectedValue(new Error('Clipboard unavailable'))
    render()
    await act(async () => pressAction(0))
    expect(alert).toHaveBeenCalledWith('Copy failed', 'Clipboard unavailable')
  })

  it('dismisses without selecting when the drawer is cancelled', () => {
    render()
    act(() => nodes('MountedDrawer')[0]!.props.onClose())
    finishClosing()
    expect(onClose).toHaveBeenCalledOnce()
    expect(nodes('Modal')).toHaveLength(0)
  })

  it('disables actions when the message has no copyable prose', () => {
    render(chatMessage('assistant', [{ type: 'image-ref', path: '/image.png' }]))
    expect(nodes('Pressable').map((node) => node.props.disabled)).toEqual([true, true])
    expect(writeText).not.toHaveBeenCalled()
  })
})
