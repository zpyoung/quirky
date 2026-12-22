import {
  AGENT_SESSION_SUBAGENT_TRANSCRIPT_METHOD,
  subagentTranscriptFrameSchema
} from '../../../shared/agent-session-subagent-transcript'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import { subscribeRuntimeRpc } from './runtime-rpc-subscribe'

export type StructuredSubagentTranscript = {
  state: 'loading' | 'live' | 'ended' | 'unsupported'
  messages: readonly { role: string; text: string }[]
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
  let settled: { role: string; text: string }[] = []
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
      messages: streaming ? [...settled, { role: 'assistant', text: streaming }] : settled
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
      settled = frame.reset ? messages : [...settled, ...messages]
    } else {
      streaming = frame.text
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
