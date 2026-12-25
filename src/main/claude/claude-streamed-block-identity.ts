import type { AgentJournalItemIdentity } from '../../shared/agent-session-journal-types'
import { claudeRecord, claudeText } from './claude-structured-item-translation'

// Under --include-partial-messages every stream_event frame carries its own
// uuid, and the block's final `assistant` frame carries yet another; only
// `message.id` ties them together. The block's first stream frame mints the
// journal identity, and the final frame lands on it in block order instead of
// appending a duplicate under its own uuid.

export type ClaudeStreamedTextDelta = {
  identity: AgentJournalItemIdentity
  text: string
  /** The block's own scope, which this registry already keys its map on. Streamed
   *  prose has no message envelope when it is persisted, so the producer travels
   *  with the delta rather than being re-read from a frame that is long gone. */
  parentToolUseId: string | null
  /** Host clock when the block began: its `content_block_start`, else its first delta. Text can
   *  trail the start by seconds, so this, not the first write, is when the block started. */
  startedAt: number
}

export type StreamedBlock = { identity: AgentJournalItemIdentity; startedAt: number }

type OpenBlock = StreamedBlock & {
  /** Whitespace received before any visible text, or null once the block awaits its final frame. */
  blankText: string | null
}

type StreamedMessage = {
  messageId: string | null
  blocks: Map<number, OpenBlock>
  /** Streamed text blocks whose final assistant frame has not arrived, in block order. */
  awaitingFinal: StreamedBlock[]
}

export type ClaudeStreamedBlockRegistry = {
  /** Text a stream_event frame appends to its block, or null while there is none to show. */
  observe: (frame: Record<string, unknown>, observedAt: number) => ClaudeStreamedTextDelta | null
  /** The streamed block a final assistant frame reconciles onto, if its block streamed. */
  reconcile: (frame: {
    sessionId: string
    parentToolUseId: string | null
    messageId: string | null
  }) => StreamedBlock | null
  clear: () => void
}

function scopeKey(sessionId: string, parentToolUseId: string | null): string {
  return `${sessionId}/${parentToolUseId ?? ''}`
}

export function createClaudeStreamedBlockRegistry(
  blockType: 'text' | 'thinking' = 'text'
): ClaudeStreamedBlockRegistry {
  const messages = new Map<string, StreamedMessage>()

  const messageFor = (scope: string): StreamedMessage => {
    let streamed = messages.get(scope)
    if (!streamed) {
      streamed = { messageId: null, blocks: new Map(), awaitingFinal: [] }
      messages.set(scope, streamed)
    }
    return streamed
  }

  const mint = (
    streamed: StreamedMessage,
    sessionId: string,
    index: number,
    uuid: string,
    startedAt: number
  ): OpenBlock => {
    const identity: AgentJournalItemIdentity = { provider: 'claude', sessionId, uuid }
    // Claude never finalizes a blank text block, but does finalize a blank thinking block.
    const block: OpenBlock = {
      identity,
      startedAt,
      blankText: blockType === 'text' ? '' : null
    }
    streamed.blocks.set(index, block)
    if (block.blankText === null) {
      streamed.awaitingFinal.push(block)
    }
    return block
  }

  const receive = (
    streamed: StreamedMessage,
    block: OpenBlock,
    received: string,
    parentToolUseId: string | null
  ): ClaudeStreamedTextDelta | null => {
    const text = (block.blankText ?? '') + received
    if (block.blankText !== null) {
      if (!text.trim()) {
        block.blankText = text
        return null
      }
      block.blankText = null
      streamed.awaitingFinal.push(block)
    }
    return { identity: block.identity, startedAt: block.startedAt, text, parentToolUseId }
  }

  return {
    observe: (frame, observedAt) => {
      const event = claudeRecord(frame.event)
      const sessionId = claudeText(frame.session_id)
      const uuid = claudeText(frame.uuid)
      if (frame.type !== 'stream_event' || !event || !sessionId || !uuid) {
        return null
      }
      const parentToolUseId = claudeText(frame.parent_tool_use_id)
      const scope = scopeKey(sessionId, parentToolUseId)
      if (event.type === 'message_start') {
        messages.set(scope, {
          messageId: claudeText(claudeRecord(event.message)?.id),
          blocks: new Map(),
          awaitingFinal: []
        })
        return null
      }
      const index = typeof event.index === 'number' ? event.index : 0
      if (event.type === 'content_block_start') {
        const block = claudeRecord(event.content_block)
        if (block?.type !== blockType) {
          return null
        }
        const streamed = messageFor(scope)
        const started = mint(streamed, sessionId, index, uuid, observedAt)
        const text = claudeText(block[blockType])
        return text ? receive(streamed, started, text, parentToolUseId) : null
      }
      if (event.type !== 'content_block_delta') {
        return null
      }
      const delta = claudeRecord(event.delta)
      const text = delta?.type === `${blockType}_delta` ? claudeText(delta[blockType]) : null
      if (!text) {
        return null
      }
      const streamed = messageFor(scope)
      const started =
        streamed.blocks.get(index) ?? mint(streamed, sessionId, index, uuid, observedAt)
      return receive(streamed, started, text, parentToolUseId)
    },
    reconcile: (frame) => {
      const streamed = messages.get(scopeKey(frame.sessionId, frame.parentToolUseId))
      if (
        !streamed ||
        (frame.messageId && streamed.messageId && frame.messageId !== streamed.messageId)
      ) {
        return null
      }
      return streamed.awaitingFinal.shift() ?? null
    },
    clear: () => messages.clear()
  }
}
