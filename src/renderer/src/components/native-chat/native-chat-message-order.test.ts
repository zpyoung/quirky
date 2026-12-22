import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../../shared/native-chat-types'
import { NATIVE_CHAT_STREAMING_ID } from '../../../../shared/native-chat-streaming'
import { compareMessages } from './native-chat-message-order'

function msg(
  overrides: Partial<NativeChatMessage> & Pick<NativeChatMessage, 'id'>
): NativeChatMessage {
  return { role: 'assistant', blocks: [], timestamp: 0, source: 'transcript', ...overrides }
}

describe('compareMessages', () => {
  it('sorts by timestamp then id for out-of-order appends', () => {
    const messages = [
      msg({ id: 'b', timestamp: 200 }),
      msg({ id: 'a', timestamp: 100 }),
      msg({ id: 'a2', timestamp: 100 }),
      msg({ id: 'a1', timestamp: 100 })
    ]
    expect(messages.sort(compareMessages).map((message) => message.id)).toEqual([
      'a',
      'a1',
      'a2',
      'b'
    ])
  })

  it('keeps the streaming preview after real content and ahead of queued sends', () => {
    const messages = [
      msg({ id: 'queued', role: 'user', timestamp: 1, queued: true }),
      msg({ id: NATIVE_CHAT_STREAMING_ID, timestamp: null }),
      msg({ id: 'reply', timestamp: 300 })
    ]
    expect(messages.sort(compareMessages).map((message) => message.id)).toEqual([
      'reply',
      NATIVE_CHAT_STREAMING_ID,
      'queued'
    ])
  })
})
