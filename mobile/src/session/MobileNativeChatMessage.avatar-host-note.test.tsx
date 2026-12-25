import { createElement } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import { AVATAR_HOST_NOTE_PRESENTATION } from '../avatar/avatar-refresh-transcript'
import { mountTree } from '../test-support/mounted-react'
import {
  chatMessage,
  hostNodes,
  proseMessage,
  textIn
} from './mobile-native-chat-message-row.test-fixture'

vi.mock('../components/MobileMarkdown', () => ({ MobileMarkdown: 'MobileMarkdown' }))

import { MobileNativeChatMessage } from './MobileNativeChatMessage'
import { styles } from './mobile-native-chat-message-styles'

const render = (message: NativeChatMessage) =>
  mountTree(createElement(MobileNativeChatMessage, { message })).root

const LINES = ['You answered: Update now', 'The avatar was given your current rules']

describe("Quirky's note to the avatar", () => {
  it('draws one quiet line per thing it said, with no bubble, copy or time', () => {
    const root = render(
      chatMessage(
        'user',
        LINES.map((text) => ({ type: 'text', text, presentation: AVATAR_HOST_NOTE_PRESENTATION })),
        { timestamp: 1_797_995_958_322 }
      )
    )
    expect(textIn(root)).toEqual(LINES)
    expect(hostNodes(root, 'Text').map((line) => line.props.numberOfLines)).toEqual([1, 1])
    expect(hostNodes(root, 'Pressable')).toHaveLength(0)
    expect(hostNodes(root, 'MobileMarkdown')).toHaveLength(0)
    expect(
      hostNodes(root, 'View').some((view) => [view.props.style].flat().includes(styles.userBubble))
    ).toBe(false)
  })

  it('keeps the same words in your bubble when you typed them', () => {
    const root = render(proseMessage('user', LINES[0] ?? ''))
    expect(hostNodes(root, 'MobileMarkdown')[0]?.props.content).toBe(LINES[0])
    expect(
      hostNodes(root, 'View').some((view) => [view.props.style].flat().includes(styles.userBubble))
    ).toBe(true)
  })
})
