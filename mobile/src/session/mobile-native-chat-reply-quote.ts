import { readNativeChatReply, type NativeChatReply } from '../../../src/shared/native-chat-reply'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'

/** A sent message's own words apart from the quote its reply header carries: the quote draws above
 *  the bubble and the bubble, its copy and its fold read only what the sender wrote. */
export function splitMobileNativeChatReplyQuote(message: NativeChatMessage): {
  message: NativeChatMessage
  quote: NativeChatReply | null
} {
  if (message.role !== 'user') {
    return { message, quote: null }
  }
  const at = message.blocks.findIndex((block) => block.type === 'text')
  const block = message.blocks[at]
  const reply = block?.type === 'text' ? readNativeChatReply(block.text) : null
  if (!block || block.type !== 'text' || !reply) {
    return { message, quote: null }
  }
  const { text, ...quote } = reply
  const blocks =
    text.trim() === ''
      ? message.blocks.filter((_, index) => index !== at)
      : message.blocks.map((each, index) => (index === at ? { ...block, text } : each))
  return { message: { ...message, blocks }, quote }
}
