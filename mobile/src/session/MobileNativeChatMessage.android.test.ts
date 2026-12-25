import { createElement } from 'react'
import { act, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import { mountTree } from '../test-support/mounted-react'
import { chatMessage, hostNodes, proseMessage } from './mobile-native-chat-message-row.test-fixture'

// iOS rows have no long press at all, so the bubble-to-actions-sheet wiring is pinned as Android.
vi.mock('react-native', async () => {
  const { platformStub, reactNativeStub } = await import('../test-support/native-module-stubs')
  return reactNativeStub({ Platform: platformStub('android') })
})
vi.mock('../components/MobileMarkdown', () => ({ MobileMarkdown: 'MobileMarkdown' }))
vi.mock('./MobileNativeChatMessageActionsSheet', () => ({
  MobileNativeChatMessageActionsSheet: 'MessageActionsSheet'
}))
vi.mock('./MobileNativeChatImageViewer', () => ({ MobileNativeChatImageViewer: 'ImageViewer' }))
vi.mock('./MobileChatAttachmentSheet', () => ({ MobileChatAttachmentSheet: 'AttachmentSheet' }))

import { MobileNativeChatMessage } from './MobileNativeChatMessage'
import { MobileNativeChatRowOverlaysHost } from './MobileNativeChatRowOverlaysHost'

/** Rows inside the chat's overlay host, keyed by id as the list keys them. */
const inChat = (...rows: NativeChatMessage[]) =>
  createElement(
    MobileNativeChatRowOverlaysHost,
    { conversation: { surfaceId: 'chat', sessionId: null } },
    rows.map((row) => createElement(MobileNativeChatMessage, { key: row.id, message: row }))
  )

const message = proseMessage('assistant', 'Read https://example.com then reply.')
const reasoning = proseMessage('reasoning', 'Weighing two approaches', {
  id: 'r1',
  timestamp: 1_000,
  state: 'completed',
  completedAt: 4_000
})

describe('MobileNativeChatMessage on Android', () => {
  let renderer: ReactTestRenderer
  const draw = (...rows: NativeChatMessage[]) => {
    renderer = mountTree(inChat(...rows))
  }
  const byType = (type: string): ReactTestInstance[] => hostNodes(renderer.root, type)
  const copyButtons = () =>
    byType('Pressable').filter((node) => node.props.accessibilityLabel === 'Copy message')

  it('opens the actions sheet from a long press on the bubble, and closes it again', () => {
    draw(message)
    expect(byType('MessageActionsSheet')).toHaveLength(0)
    expect(copyButtons()).toHaveLength(1)

    const [bubble] = byType('Pressable')
    expect(typeof bubble!.props.onLongPress).toBe('function')
    // The markdown gets the same handler, so a link span or image under the finger opens the sheet.
    const [markdown] = byType('MobileMarkdown')
    expect(markdown!.props.onLongPress).toBe(bubble!.props.onLongPress)
    expect(markdown!.props.rangeSelectable).toBe(true)

    act(() => bubble!.props.onLongPress())
    const [sheet] = byType('MessageActionsSheet')
    expect(sheet!.props.message).toBe(message)

    act(() => sheet!.props.onClose())
    expect(byType('MessageActionsSheet')).toHaveLength(0)
  })

  it('opens the actions sheet from a long press on an attached picture, not the viewer', () => {
    draw(
      chatMessage('user', [
        { type: 'text', text: 'Here is the screen.' },
        { type: 'image-ref', url: 'file:///a.jpg', alt: 'a photo' }
      ])
    )
    const [bubble] = byType('Pressable')
    const picture = renderer.root.findByProps({ accessibilityRole: 'imagebutton' })
    expect(picture.props.onLongPress).toBe(bubble!.props.onLongPress)
    act(() => picture.props.onLongPress())
    expect(byType('MessageActionsSheet')).toHaveLength(1)
  })

  it('disables inline selection for host notices too', () => {
    draw(
      chatMessage('system', [
        { type: 'text', text: 'fallback', presentation: 'history-item-too-large' }
      ])
    )
    const texts = byType('Text').filter((node) => node.props.selectable !== undefined)
    expect(texts).toHaveLength(1)
    expect(texts[0]!.props.selectable).toBe(false)
    act(() => byType('Pressable')[0]!.props.onLongPress())
    expect(byType('MessageActionsSheet')).toHaveLength(1)
  })

  it("opens the actions sheet from a long press on a plan's link", () => {
    draw(
      chatMessage('system', [
        {
          type: 'text',
          text: '1. Read [the guide](https://example.com)',
          presentation: 'plan-document'
        }
      ])
    )
    const [bubble] = byType('Pressable')
    const [plan] = byType('MobileMarkdown')
    expect(plan!.props.onLongPress).toBe(bubble!.props.onLongPress)
    act(() => plan!.props.onLongPress())
    expect(byType('MessageActionsSheet')).toHaveLength(1)
  })

  it('opens the actions sheet from a long press on an expanded reasoning row, not on its headline', () => {
    draw(reasoning)
    const [toggle] = byType('Pressable')
    // A long press on the headline stays a plain toggle tap.
    expect(toggle!.props.onLongPress).toBeUndefined()
    act(() => toggle!.props.onPress())

    const body = byType('Pressable').find((node) => node.props.onLongPress !== undefined)
    expect(typeof body?.props.onLongPress).toBe('function')
    const [markdown] = byType('MobileMarkdown')
    expect(markdown!.props.onLongPress).toBe(body!.props.onLongPress)

    act(() => body!.props.onLongPress())
    const [sheet] = byType('MessageActionsSheet')
    expect(sheet!.props.message).toBe(reasoning)
    act(() => sheet!.props.onClose())
    expect(byType('MessageActionsSheet')).toHaveLength(0)
  })

  it('keeps the actions sheet open while the transcript row replaces the sent message under it', () => {
    // A sent message is drawn as its echo until the transcript catches up with a row of its own id.
    const echo = proseMessage('user', 'Follow-up for the sheet test.', { id: 'pending-1' })
    draw(message, echo)
    const bodies = byType('Pressable').filter((node) => node.props.onLongPress !== undefined)
    act(() => bodies.at(-1)!.props.onLongPress())
    expect(byType('MessageActionsSheet').map((sheet) => sheet.props.message.id)).toEqual([
      'pending-1'
    ])

    act(() => renderer.update(inChat(message, { ...echo, id: 'transcript-7' })))
    expect(byType('MessageActionsSheet').map((sheet) => sheet.props.message.id)).toEqual([
      'pending-1'
    ])
  })

  it('renders the user bubble without inline selection', () => {
    draw({ ...message, id: 'u1', role: 'user' })
    // Markdown owns the bubble's text; on Android a long press on a link span opens the sheet.
    const [markdown, ...others] = byType('MobileMarkdown')
    expect(others).toHaveLength(0)
    expect(markdown?.props).toMatchObject({ rangeSelectable: true, tone: 'userMessage' })
    expect(markdown?.props.onLongPress).toEqual(expect.any(Function))
    expect(copyButtons()).toHaveLength(1)
    act(() => byType('Pressable')[0]!.props.onLongPress())
    expect(byType('MessageActionsSheet')).toHaveLength(1)
  })
})
