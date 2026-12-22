// Live subagent transcripts: frames go from the adapter to the one stream that asked and are never
// journaled. A stream ends when its reader closes it, its agent reports it over, or the provider
// child that serves it goes.

import type { SubagentTranscriptFrame } from '../../../shared/agent-session-subagent-transcript'
import type { StructuredAgentSessionAdapter } from './structured-agent-session-adapter'
import type { StructuredAgentSessionLogger } from './structured-agent-session-logger'

export const SUBAGENT_TRANSCRIPT_STREAM_LIMIT = 8

export type SubagentTranscriptRequest = {
  sessionId: string
  runId: string
  onFrame(frame: SubagentTranscriptFrame): void
}

type Stream = {
  sessionId: string
  /** The child the stream was opened on; a later one does not serve it. */
  child: object
  /** Null once ended. */
  onFrame: SubagentTranscriptRequest['onFrame'] | null
  unsubscribe?: () => Promise<void>
}

export class StructuredAgentSessionSubagentTranscripts {
  private readonly streams = new Set<Stream>()

  constructor(
    private readonly ports: {
      adapter: () => Pick<StructuredAgentSessionAdapter, 'subscribeSubagentTranscript'>
      /** The provider child serving the chat, by identity; null with none running. */
      child: (sessionId: string) => object | null
      logger: () => StructuredAgentSessionLogger
    }
  ) {}

  /** Resolves to the stream's close. Throws `subagent_stream_unsupported` for an agent that
   *  streams none, and `subagent_stream_limit` past the streams one host runs at once. */
  open = async (request: SubagentTranscriptRequest): Promise<() => void> => {
    const { sessionId, runId } = request
    const child = this.ports.child(sessionId)
    if (!child) {
      request.onFrame({ type: 'ended', reason: 'session-closed' })
      return () => {}
    }
    const adapter = this.ports.adapter()
    if (!adapter.subscribeSubagentTranscript) {
      throw new Error('subagent_stream_unsupported')
    }
    if (this.streams.size >= SUBAGENT_TRANSCRIPT_STREAM_LIMIT) {
      throw new Error('subagent_stream_limit')
    }
    // Held before the agent answers, so requests in flight count against the limit.
    const stream: Stream = { sessionId, child, onFrame: request.onFrame }
    this.streams.add(stream)
    try {
      const { unsubscribe } = await adapter.subscribeSubagentTranscript({
        sessionId,
        runId,
        onFrame: (frame) => {
          stream.onFrame?.(frame)
          if (frame.type === 'ended') {
            this.end(stream)
          }
        }
      })
      stream.unsubscribe = unsubscribe
      if (!stream.onFrame) {
        this.unsubscribe(stream)
      }
    } catch (error) {
      if (stream.onFrame && this.ports.child(sessionId) === child) {
        this.end(stream)
        this.warn('the agent refused a subagent transcript', sessionId, error)
        throw new Error('subagent_stream_unsupported')
      }
      this.end(stream, 'session-closed')
    }
    return () => this.end(stream)
  }

  /** Ends the streams of a chat whose provider child is no longer the one they were opened on. */
  releaseEnded(sessionId: string): void {
    for (const stream of this.streams) {
      if (stream.sessionId === sessionId && this.ports.child(sessionId) !== stream.child) {
        this.end(stream, 'session-closed')
      }
    }
  }

  closeAll(): void {
    for (const stream of this.streams) {
      this.end(stream, 'session-closed')
    }
  }

  private end(stream: Stream, reason?: 'session-closed'): void {
    const { onFrame } = stream
    if (!onFrame) {
      return
    }
    stream.onFrame = null
    this.streams.delete(stream)
    this.unsubscribe(stream)
    if (reason) {
      try {
        onFrame({ type: 'ended', reason })
      } catch (error) {
        this.warn('a subagent transcript reader is gone', stream.sessionId, error)
      }
    }
  }

  private unsubscribe(stream: Stream): void {
    const { unsubscribe, sessionId } = stream
    stream.unsubscribe = undefined
    void unsubscribe?.().catch((error: unknown) =>
      this.warn('a subagent transcript did not unsubscribe', sessionId, error)
    )
  }

  private warn(message: string, sessionId: string, error: unknown): void {
    this.ports.logger().warn(message, { scope: 'subagent-transcript', sessionId, error })
  }
}
