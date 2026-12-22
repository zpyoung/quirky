import { AGENT_SESSION_HISTORY_MAX_LIMIT } from '../../../shared/agent-session-wire'
import {
  AGENT_SESSION_SUBAGENT_TRANSCRIPT_METHOD,
  subagentTranscriptFrameSchema
} from '../../../shared/agent-session-subagent-transcript'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import { sliceTailAtCodeUnitLimit } from '../../../shared/surrogate-safe-text-slice'
import { subscribeRuntimeRpc } from './runtime-rpc-subscribe'

/** As many as the most rows one page of history hands the built-in subagent sheet. */
export const SUBAGENT_TRANSCRIPT_MAX_MESSAGES = AGENT_SESSION_HISTORY_MAX_LIMIT
/** In UTF-16 code units; the smallest frame a host fills, a phone's, is 640 KiB. */
export const SUBAGENT_TRANSCRIPT_MAX_TEXT_LENGTH = 512 * 1024

type TranscriptMessage = { role: string; text: string }

export type StructuredSubagentTranscript = {
  state: 'loading' | 'live' | 'ended' | 'unsupported'
  messages: readonly TranscriptMessage[]
}

/** The newest messages within both limits; one longer than the size limit keeps its end. */
function newestWithinLimits(messages: readonly TranscriptMessage[]): TranscriptMessage[] {
  const kept: TranscriptMessage[] = []
  let room = SUBAGENT_TRANSCRIPT_MAX_TEXT_LENGTH
  for (const message of messages.slice(-SUBAGENT_TRANSCRIPT_MAX_MESSAGES).toReversed()) {
    const length = message.role.length + message.text.length
    if (length > room) {
      if (kept.length === 0) {
        const text = sliceTailAtCodeUnitLimit(message.text, room - message.role.length)
        kept.push({ role: message.role, text })
      }
      break
    }
    kept.push(message)
    room -= length
  }
  return kept.toReversed()
}

/** A host that predates the method, or an agent that streams none. */
function saysUnsupported(error: unknown): boolean {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : null
  const message =
    typeof error === 'object' && error !== null && 'message' in error ? String(error.message) : ''
  return code === 'method_not_found' || message.includes('subagent_stream_unsupported')
}

/**
 * Follows one subagent run for as long as the reader holds it. The stream ends for good when the
 * reader closes it, the host reports it over, or the connection drops; `onChange` is not called
 * after `close`.
 */
export function openStructuredSubagentTranscript(args: {
  target: RuntimeClientTarget
  sessionId: string
  runId: string
  onChange: (transcript: StructuredSubagentTranscript) => void
}): { close(): void } {
  const { target, sessionId, runId, onChange } = args
  let settled: TranscriptMessage[] = []
  let streaming = ''
  let done = false
  let handle: { unsubscribe: () => void } | null = null
  const release = (): void => {
    done = true
    handle?.unsubscribe()
    handle = null
  }
  const publish = (state: StructuredSubagentTranscript['state']): void => {
    onChange({
      state,
      messages: streaming
        ? newestWithinLimits([...settled, { role: 'assistant', text: streaming }])
        : settled
    })
  }
  const finish = (state: 'ended' | 'unsupported'): void => {
    if (!done) {
      release()
      publish(state)
    }
  }
  const onFrame = (value: unknown): void => {
    const parsed = subagentTranscriptFrameSchema.safeParse(value)
    if (done || !parsed.success) {
      return
    }
    const frame = parsed.data
    if (frame.type === 'ended') {
      finish(frame.reason === 'unsupported' ? 'unsupported' : 'ended')
      return
    }
    if (frame.type === 'entries') {
      const messages = frame.messages.map(({ role, text }) => ({ role, text }))
      settled = newestWithinLimits(frame.reset ? messages : [...settled, ...messages])
    } else {
      streaming = sliceTailAtCodeUnitLimit(frame.text, SUBAGENT_TRANSCRIPT_MAX_TEXT_LENGTH)
    }
    publish('live')
  }
  const fail = (error: unknown): void => finish(saysUnsupported(error) ? 'unsupported' : 'ended')
  void subscribeRuntimeRpc(
    target,
    AGENT_SESSION_SUBAGENT_TRANSCRIPT_METHOD,
    { sessionId, runId },
    { onEvent: onFrame, onError: fail, onClose: () => finish('ended') }
  ).then((opened) => {
    if (done) {
      opened.unsubscribe()
    } else {
      handle = opened
    }
  }, fail)
  return { close: release }
}
