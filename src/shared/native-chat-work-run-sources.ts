// Which journal item a tool block came from. Folding moves calls out of their own rows and into
// the assistant row before them, and the row loses the identity each call had; work run step
// keys and timing need it back. Held beside the blocks, so nothing new crosses the wire.

import type { NativeChatBlock, NativeChatMessage } from './native-chat-types'

export type NativeChatBlockSource = {
  /** The journal item the block was projected from. */
  itemId: string
  /** The block's place among that item's tool calls, which keys a second call of one item. */
  part: number
  /** Host clock when the item was first seen, when the row carried one. */
  observedAt?: number
}

const sources = new WeakMap<NativeChatBlock, NativeChatBlockSource>()

/**
 * Remembers each tool call and result block's own row, before a fold can combine rows. A block
 * already remembered keeps its first source, so folding a folded list again changes nothing.
 */
export function recordNativeChatBlockSources(messages: readonly NativeChatMessage[]): void {
  for (const message of messages) {
    let part = 0
    for (const block of message.blocks) {
      if (block.type !== 'tool-call' && block.type !== 'tool-result') {
        continue
      }
      if (!sources.has(block)) {
        sources.set(block, {
          itemId: message.id,
          part: block.type === 'tool-call' ? part : Math.max(0, part - 1),
          ...(message.timestamp === null ? {} : { observedAt: message.timestamp })
        })
      }
      if (block.type === 'tool-call') {
        part += 1
      }
    }
  }
}

/** The row a block was projected from, or undefined for one no projection recorded. */
export function nativeChatBlockSource(block: NativeChatBlock): NativeChatBlockSource | undefined {
  return sources.get(block)
}
