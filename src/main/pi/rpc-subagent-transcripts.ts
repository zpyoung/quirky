// Live, read-only transcripts of single subagent runs, forwarded from Pi to whoever subscribed.
// Nothing here is journaled.

import { z } from 'zod'
import {
  SUBAGENT_TRANSCRIPT_MAX_ROLE_LENGTH,
  type SubagentTranscriptFrame
} from '../../shared/agent-session-subagent-transcript'
import { JsonlRpcResponseError, type JsonlRpcRecord } from '../jsonl-rpc/peer'
import {
  boundInlineText,
  JOURNAL_RUNNING_PREVIEW_LIMITS,
  utf8Head
} from '../native-chat/agent-session-journal/journal-payload-bounds'
import { BOUNDED_FRAME_CONTENT_BUDGET_BYTES } from '../native-chat/agent-session-wire/agent-session-history-page-bounds'
import { jsonBytes } from '../native-chat/agent-session-wire/json-string-shortening'
import { chunkedByBytes } from '../native-chat/agent-session-wire/structured-agent-session-agent-data'
import { piRpcContentSchema } from './rpc-protocol'

/** Pi's own bound on streams open at once. */
const MAX_STREAMS = 8
/** A settled run's last entries can still be on their way. */
export const PI_RPC_SUBAGENT_END_DELAY_MS = 1_000
const STREAMING_CUT_NOTE = '\n[Quirky: output truncated]'
const MESSAGE_TEXT_LIMITS = { inlineHeadBytes: 256 * 1024 }
// JSON spends up to six bytes on one, so this head fits a frame whatever it holds.
const ESCAPED_TEXT_LIMITS = { inlineHeadBytes: Math.floor(BOUNDED_FRAME_CONTENT_BUDGET_BYTES / 7) }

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
  /** Subscribes started so far: only a failure of the newest can leave the agent not streaming. */
  attempts: number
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

function framedText(text: string): string {
  const cut = boundInlineText(text, MESSAGE_TEXT_LIMITS).text
  return jsonBytes(cut) < ESCAPED_TEXT_LIMITS.inlineHeadBytes * 6
    ? cut
    : boundInlineText(text, ESCAPED_TEXT_LIMITS).text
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
    const stream = open ?? {
      listeners: new Set<Listener>(),
      streaming: '',
      cut: false,
      attempts: 0
    }
    this.streams.set(runId, stream)
    stream.listeners.add(onFrame)
    // A listener joining just before the end needs the whole delay to hear the run again.
    if (stream.ending) {
      clearTimeout(stream.ending)
      stream.ending = undefined
      this.finish(runId)
    }
    const attempt = ++stream.attempts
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
      if (this.drop(runId, stream, onFrame)) {
        // a timed-out subscribe may still be accepted; sending now keeps this ahead of a new one
        void this.deps.request('subagent_unsubscribe', { runId }).catch(() => {})
      } else if (this.isNewestAttempt(runId, stream, attempt)) {
        void this.restore(runId, stream)
      }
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
    stream.ending = setTimeout(
      () => this.end(runId, stream, 'finished'),
      PI_RPC_SUBAGENT_END_DELAY_MS
    )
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

  private isNewestAttempt(runId: string, stream: Stream, attempt: number): boolean {
    return this.streams.get(runId) === stream && stream.attempts === attempt
  }

  /** One more subscribe for the listeners a failed join left; they hear the end if it fails too. */
  private async restore(runId: string, stream: Stream): Promise<void> {
    const attempt = ++stream.attempts
    // The failed request may have reached the agent, and only a new subscription replays the run.
    await this.deps.request('subagent_unsubscribe', { runId }).catch(() => {})
    if (!this.isNewestAttempt(runId, stream, attempt)) {
      return
    }
    try {
      await this.deps.request('subagent_subscribe', { runId })
    } catch (error) {
      if (this.isNewestAttempt(runId, stream, attempt)) {
        this.deps.diagnostic('Subagent stream could not be restored', error)
        this.end(runId, stream, 'session-closed')
      }
    }
  }

  /** Frees the slot before the listeners hear, so one subscribing again gets a new stream. */
  private end(runId: string, stream: Stream, reason: 'finished' | 'session-closed'): void {
    clearTimeout(stream.ending)
    this.streams.delete(runId)
    void this.closeAtAgent(runId)
    this.emit(stream, { type: 'ended', reason })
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
      const { timestamp } = message.data
      const role = message.data.role.slice(0, SUBAGENT_TRANSCRIPT_MAX_ROLE_LENGTH)
      return [
        { role, text: framedText(text), ...(timestamp !== undefined ? { at: timestamp } : {}) }
      ]
    })
    // Only the first part may reset: each later one appends, as every released reader does.
    const parts = chunkedByBytes(messages, BOUNDED_FRAME_CONTENT_BUDGET_BYTES)
    for (const [index, part] of parts.entries()) {
      this.emit(stream, {
        type: 'entries',
        reset: index === 0 && parsed.data.reset,
        messages: part
      })
    }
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
