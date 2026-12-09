import { describe, expect, it } from 'vitest'
import { nativeChatReplyFor, readNativeChatReply, withNativeChatReply } from './native-chat-reply'

describe('chat reply quotes', () => {
  it('keeps multiline quotes and the typed message separate', () => {
    const target = { author: 'Claude', excerpt: 'First\n\n> nested quote' }
    const text = '  Follow-up\r\ncode\r\n'
    expect(readNativeChatReply(withNativeChatReply(text, target))).toEqual({ ...target, text })
  })

  it('quotes only the new words when replying to a reply', () => {
    const firstReply = withNativeChatReply('My answer', { author: 'Claude', excerpt: 'Question' })
    expect(nativeChatReplyFor(firstReply, null)).toEqual({ author: null, excerpt: 'My answer' })
  })

  it('keeps non-BMP characters intact at the excerpt limit', () => {
    expect(nativeChatReplyFor('💡'.repeat(501), null)?.excerpt).toBe('💡'.repeat(499) + '…')
  })

  it('does not rewrite a message containing only a quote heading', () => {
    expect(readNativeChatReply('> Replying to my earlier message:\n\nNo quote')).toBeNull()
  })
})
