import { describe, expect, it } from 'vitest'
import { withNativeChatReply } from '../../../src/shared/native-chat-reply'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import { splitMobileNativeChatReplyQuote } from './mobile-native-chat-reply-quote'

const sent = (text: string): NativeChatMessage => ({
  id: 'u1',
  role: 'user',
  timestamp: null,
  source: 'transcript',
  blocks: [{ type: 'text', text }]
})

describe('splitMobileNativeChatReplyQuote', () => {
  it('draws the quoted excerpt apart from the words the owner wrote', () => {
    const text = withNativeChatReply('looks right', {
      author: 'Claude',
      excerpt: "Here's the mock. Five screens,\npicked from the tabs along the top."
    })
    const { message, quote } = splitMobileNativeChatReplyQuote(sent(text))
    expect(quote).toEqual({
      author: 'Claude',
      excerpt: "Here's the mock. Five screens,\npicked from the tabs along the top."
    })
    expect(message.blocks).toEqual([{ type: 'text', text: 'looks right' }])
  })

  it('leaves a message without a reply header as it was', () => {
    const message = sent('> a quote the owner typed\n\nplain')
    expect(splitMobileNativeChatReplyQuote(message)).toEqual({ message, quote: null })
  })
})
