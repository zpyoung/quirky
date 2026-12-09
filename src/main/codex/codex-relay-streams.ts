import { isProviderRecord } from '../provider-process/provider-json-record'
import {
  CODEX_ITEM_STREAM_TYPES,
  REASONING_PART_METHOD
} from './codex-structured-item-stream-events'
import { codexStructuredItemKey } from './codex-structured-item-stream-bounds'
import { readFirstString, readTextContent } from './codex-item-field-readers'
import { readCodexTurnId } from './codex-structured-thread-facts'

const STREAM_ITEMS = {
  agentMessage: true,
  reasoning: true,
  plan: true,
  commandExecution: true,
  fileChange: true
}
const CONTINUATION_PREFIX = 'relay-continuation:'
export const CODEX_RELAY_CONTINUATION_RETIRED = 'quirky/relayContinuationRetired'

export function codexRelayContinuedItemId(id: string): string | null {
  return id.startsWith(CONTINUATION_PREFIX) ? id.slice(CONTINUATION_PREFIX.length) : null
}

type KeptStream = {
  start: number
  threadId: string
  turnId: string | null
  command: boolean
  continuation: boolean
}

function hasCompleteText(item: Record<string, unknown>): boolean {
  switch (item.type) {
    case 'agentMessage':
      return (
        typeof item.text === 'string' || (Array.isArray(item.content) && item.content.length > 0)
      )
    case 'reasoning':
      return (
        (readTextContent(item, 'text') ??
          readTextContent(item, 'summary') ??
          readTextContent(item, 'content')) !== null
      )
    case 'plan':
      return readTextContent(item, 'text') !== null
    case 'commandExecution':
      return readFirstString(item, ['aggregatedOutput', 'aggregated_output']) !== null
    case 'fileChange':
      return Array.isArray(item.changes) && item.changes.length > 0
    default:
      return false
  }
}

/** A durable checkpoint can ack through a delta, but must retain its start for a clean rebuild. */
export class CodexRelayStreams {
  private readonly open = new Map<string, KeptStream>()
  truncated = false

  get keepFrom(): number | undefined {
    return this.open.values().next().value?.start
  }

  dispatch(
    message: Record<string, unknown>,
    seq: number,
    deliver: (message: Record<string, unknown>) => void
  ): void {
    const { method, params } = message
    if (
      typeof method !== 'string' ||
      !isProviderRecord(params) ||
      typeof params.threadId !== 'string'
    ) {
      deliver(message)
      return
    }
    const { threadId, item } = params
    const turnId = readCodexTurnId(params)
    if (method === 'turn/completed' || method === 'thread/closed') {
      for (const [key, stream] of this.open) {
        if (
          stream.threadId === threadId &&
          (method === 'thread/closed' ||
            (!stream.command && (stream.turnId === null || stream.turnId === turnId)))
        ) {
          this.open.delete(key)
        }
      }
    } else if (
      (method === 'item/started' || method === 'item/completed') &&
      isProviderRecord(item) &&
      typeof item.id === 'string' &&
      typeof item.type === 'string' &&
      Object.hasOwn(STREAM_ITEMS, item.type)
    ) {
      const key = codexStructuredItemKey(threadId, item.id)
      if (method === 'item/completed') {
        const continuation = this.open.get(key)?.continuation === true
        this.open.delete(key)
        deliver(message)
        if (continuation && hasCompleteText(item)) {
          deliver({
            method: CODEX_RELAY_CONTINUATION_RETIRED,
            params: { threadId, itemId: `${CONTINUATION_PREFIX}${item.id}` }
          })
        }
        return
      }
      if (!this.open.has(key) && (item.status === undefined || item.status === 'inProgress')) {
        this.open.set(key, {
          start: seq,
          threadId,
          turnId,
          command: item.type === 'commandExecution',
          continuation: false
        })
      }
    } else if (
      (Object.hasOwn(CODEX_ITEM_STREAM_TYPES, method) || method === REASONING_PART_METHOD) &&
      typeof params.itemId === 'string'
    ) {
      const key = codexStructuredItemKey(threadId, params.itemId)
      let stream = this.open.get(key)
      if (!stream) {
        stream = {
          start: seq,
          threadId,
          turnId,
          command: method === 'item/commandExecution/outputDelta',
          continuation: this.truncated
        }
        this.open.set(key, stream)
      }
      if (stream.continuation) {
        deliver({
          ...message,
          params: { ...params, itemId: `${CONTINUATION_PREFIX}${params.itemId}` }
        })
        return
      }
    }
    deliver(message)
  }
}
