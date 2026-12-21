// Live, read-only transcripts of single subagent runs, forwarded from Pi to whoever subscribed.
// Nothing here is journaled.

import { z } from 'zod'
import type { SubagentTranscriptFrame } from '../../shared/agent-session-subagent-transcript'
import { JsonlRpcResponseError, type JsonlRpcRecord } from '../jsonl-rpc/peer'
import {
  JOURNAL_RUNNING_PREVIEW_LIMITS,
  utf8Head
} from '../native-chat/agent-session-journal/journal-payload-bounds'
import { piRpcContentSchema } from './rpc-protocol'

/** Pi's own bound on streams open at once. */
const MAX_STREAMS = 8
/** A settled run's last entries can still be on their way. */
export const PI_RPC_SUBAGENT_END_DELAY_MS = 1_000
const STREAMING_CUT_NOTE = '\n[Quirky: output truncated]'

const messageSchema = z.object({
  role: z.string().min(1),
  content: z.union([z.string(), z.array(piRpcContentSchema)]).optional(),
  summary: z.string().optional(),
  timestamp: z.number().optional().catch(undefined)
})
const entriesSchema = z.object({
  runId: z.string(),
  reset: z.boolean(),
  messages: z.array(z.unknown())
})
const eventSchema = z.looseObject({
  type: z.string(),
  message: z.unknown().optional(),
  assistantMessageEvent: z
    .looseObject({ type: z.string(), delta: z.string().optional() })
    .optional()
})
const eventsSchema = z.object({ runId: z.string(), events: z.array(z.unknown()) })

export class PiRpcSubagentStreamError extends Error {
  constructor(readonly code: 'subagent_stream_limit' | 'subagent_stream_unsupported') {
    super(code)
    this.name = 'PiRpcSubagentStreamError'
  }
}

type Listener = (frame: SubagentTranscriptFrame) => void
type Stream = {
  listeners: Set<Listener>
  streaming: string
  /** The streaming text reached its limit, so the rest of its message is left out. */
  cut: boolean
  ending?: ReturnType<typeof setTimeout>
}

export type PiRpcSubagentTranscriptDeps = {
  request: (command: string, params: Record<string, unknown>) => Promise<unknown>
  hasFinished: (runId: string) => boolean
  diagnostic: (message: string, error?: unknown) => void
}

function textOf(message: z.infer<typeof messageSchema>): string {
  const content = message.content ?? message.summary ?? ''
  return typeof content === 'string'
    ? content
    : content.flatMap((block) => (block.text === undefined ? [] : [block.text])).join('\n')
}

export class PiRpcSubagentTranscripts {
  private readonly streams = new Map<string, Stream>()
  private closed = false

  constructor(private readonly deps: PiRpcSubagentTranscriptDeps) {}

  /** Throws `PiRpcSubagentStreamError` past the stream limit, or when the agent has no streams. */
  async subscribe(runId: string, onFrame: Listener): Promise<{ unsubscribe(): Promise<void> }> {
    if (this.closed) {
      onFrame({ type: 'ended', reason: 'session-closed' })
      return { unsubscribe: async () => {} }
    }
    const open = this.streams.get(runId)
    if (!open && this.streams.size >= MAX_STREAMS) {
      throw new PiRpcSubagentStreamError('subagent_stream_limit')
    }
    const stream = open ?? { listeners: new Set<Listener>(), streaming: '', cut: false }
    this.streams.set(runId, stream)
    stream.listeners.add(onFrame)
    // A listener joining just before the end needs the whole delay to hear the run again.
    if (stream.ending) {
      clearTimeout(stream.ending)
      stream.ending = undefined
      this.finish(runId)
    }
    try {
      // Pi replays a run from its start only for a new subscription.
      if (open) {
        await this.deps.request('subagent_unsubscribe', { runId })
      }
      // The run can end meanwhile, and subscribing then would leave it open at the agent.
      if (this.streams.get(runId) === stream) {
        await this.deps.request('subagent_subscribe', { runId })
      }
    } catch (error) {
      this.drop(runId, stream, onFrame)
      throw error instanceof JsonlRpcResponseError
        ? new PiRpcSubagentStreamError('subagent_stream_unsupported')
        : error
    }
    return {
      unsubscribe: async () => {
        if (this.drop(runId, stream, onFrame) && !this.closed) {
          await this.closeAtAgent(runId)
        }
      }
    }
  }

  receive(frame: JsonlRpcRecord): void {
    if (frame.type === 'subagent_entries') {
      this.entries(frame)
    } else if (frame.type === 'subagent_events') {
      this.events(frame)
    }
  }

  /** The run settled: its subscribers hear it ended, after what is still arriving. */
  finish(runId: string): void {
    const stream = this.streams.get(runId)
    if (!stream || stream.ending) {
      return
    }
    stream.ending = setTimeout(() => this.end(runId, stream), PI_RPC_SUBAGENT_END_DELAY_MS)
    stream.ending.unref?.()
  }

  /** The child is gone: every stream ends with it. */
  close(): void {
    this.closed = true
    for (const stream of this.streams.values()) {
      clearTimeout(stream.ending)
      this.emit(stream, { type: 'ended', reason: 'session-closed' })
    }
    this.streams.clear()
  }

  /** Frees the slot before the listeners hear, so one subscribing again gets a new stream. */
  private end(runId: string, stream: Stream): void {
    this.streams.delete(runId)
    void this.closeAtAgent(runId)
    this.emit(stream, { type: 'ended', reason: 'finished' })
    stream.listeners.clear()
    stream.streaming = ''
  }

  private async closeAtAgent(runId: string): Promise<void> {
    await this.deps
      .request('subagent_unsubscribe', { runId })
      .catch((error: unknown) => this.deps.diagnostic('Subagent stream could not be closed', error))
  }

  /** Whether that was the stream's last subscriber. */
  private drop(runId: string, stream: Stream, listener: Listener): boolean {
    if (this.streams.get(runId) !== stream || !stream.listeners.delete(listener)) {
      return false
    }
    if (stream.listeners.size > 0) {
      return false
    }
    clearTimeout(stream.ending)
    this.streams.delete(runId)
    return true
  }

  private entries(frame: JsonlRpcRecord): void {
    const parsed = entriesSchema.safeParse(frame)
    if (!parsed.success) {
      this.deps.diagnostic('Dropped malformed subagent entries')
      return
    }
    const stream = this.streams.get(parsed.data.runId)
    if (!stream) {
      return
    }
    const messages = parsed.data.messages.flatMap((value) => {
      const message = messageSchema.safeParse(value)
      const text = message.success ? textOf(message.data) : ''
      if (!message.success || !text) {
        return []
      }
      const { role, timestamp } = message.data
      return [{ role, text, ...(timestamp !== undefined ? { at: timestamp } : {}) }]
    })
    this.emit(stream, { type: 'entries', reset: parsed.data.reset, messages })
    if (this.deps.hasFinished(parsed.data.runId)) {
      this.finish(parsed.data.runId)
    }
  }

  private events(frame: JsonlRpcRecord): void {
    const parsed = eventsSchema.safeParse(frame)
    if (!parsed.success) {
      this.deps.diagnostic('Dropped malformed subagent events')
      return
    }
    const stream = this.streams.get(parsed.data.runId)
    if (!stream) {
      return
    }
    let { streaming: text, cut } = stream
    for (const value of parsed.data.events) {
      const event = eventSchema.safeParse(value)
      if (!event.success) {
        continue
      }
      const { type, assistantMessageEvent: update } = event.data
      const message = messageSchema.safeParse(event.data.message)
      if (type === 'message_start' && message.success && message.data.role === 'assistant') {
        text = textOf(message.data)
        cut = false
      } else if (type === 'message_update' && update?.type === 'text_delta' && !cut) {
        text += update.delta ?? ''
      } else if (type === 'message_end') {
        text = ''
        cut = false
      }
      const limit = JOURNAL_RUNNING_PREVIEW_LIMITS.inlineHeadBytes
      if (!cut && Buffer.byteLength(text) > limit) {
        text = `${utf8Head(text, limit)}${STREAMING_CUT_NOTE}`
        cut = true
      }
    }
    stream.cut = cut
    if (text !== stream.streaming) {
      stream.streaming = text
      this.emit(stream, { type: 'streaming', text })
    }
  }

  private emit(stream: Stream, frame: SubagentTranscriptFrame): void {
    for (const listener of stream.listeners) {
      listener(frame)
    }
  }
}
