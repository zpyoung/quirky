import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SubagentTranscriptFrame } from '../../../../shared/agent-session-subagent-transcript'
import {
  clearStructuredHostStub,
  dispatcher,
  hostCalls,
  installStructuredHostStub,
  SESSION,
  STRUCTURED_CLIENT
} from './structured-agent-session-rpc.test-fixture'
import { STRUCTURED_AGENT_SESSION_SUBAGENT_TRANSCRIPT_METHODS } from './structured-agent-session-subagent-transcript'
import { ALL_RPC_METHODS } from '.'

const METHOD = 'agentSession.subscribeSubagentTranscript'
const close = vi.fn()

beforeEach(() => {
  installStructuredHostStub()
  close.mockReset()
})
afterEach(clearStructuredHostStub)

function streamed(frames: SubagentTranscriptFrame[]) {
  hostCalls.subscribeSubagentTranscript = vi.fn(
    async (input: { onFrame: (frame: SubagentTranscriptFrame) => void }) => {
      frames.forEach(input.onFrame)
      return close
    }
  )
}

async function open(
  params: unknown,
  client: Parameters<ReturnType<typeof dispatcher>['dispatchStreaming']>[2] = STRUCTURED_CLIENT,
  runtime: Record<string, unknown> = {}
) {
  const replies: { ok: boolean; result?: unknown; error?: { code: string; message: string } }[] = []
  await dispatcher(runtime, STRUCTURED_AGENT_SESSION_SUBAGENT_TRANSCRIPT_METHODS).dispatchStreaming(
    { id: 'request-1', authToken: 'token', method: METHOD, params },
    (raw) => replies.push(JSON.parse(raw)),
    client
  )
  return replies
}

describe('agentSession.subscribeSubagentTranscript', () => {
  it('is registered on the runtime', () => {
    expect(ALL_RPC_METHODS.map((method) => method.name)).toContain(METHOD)
  })

  it('streams the frames of one run and closes with the stream', async () => {
    const frames: SubagentTranscriptFrame[] = [
      { type: 'entries', reset: true, messages: [{ role: 'assistant', text: 'hi' }] },
      { type: 'streaming', text: 'more' }
    ]
    streamed(frames)
    let release = () => {}
    const replies = await open({ sessionId: SESSION, runId: 'run-1' }, STRUCTURED_CLIENT, {
      registerSubscriptionCleanup: (_id: string, cleanup: () => void) => {
        release = cleanup
      }
    })

    expect(replies.map((reply) => reply.result)).toEqual(frames)
    expect(hostCalls.subscribeSubagentTranscript).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: SESSION, runId: 'run-1' })
    )
    expect(close).not.toHaveBeenCalled()
    release()
    expect(close).toHaveBeenCalledTimes(1)
  })

  it.each(['subagent_stream_limit', 'subagent_stream_unsupported'])(
    'answers a %s refusal by its code and frees its subscription',
    async (code) => {
      hostCalls.subscribeSubagentTranscript = vi.fn(async () => {
        throw new Error(code)
      })
      const cleanupSubscription = vi.fn()
      const [reply] = await open({ sessionId: SESSION, runId: 'run-1' }, STRUCTURED_CLIENT, {
        cleanupSubscription
      })
      expect(reply).toMatchObject({ ok: false, error: { code, message: code } })
      expect(cleanupSubscription).toHaveBeenCalled()
    }
  )

  it.each([
    ['a client without structured sessions', { sessionId: SESSION, runId: 'r' }, []],
    ['an empty run id', { sessionId: SESSION, runId: '' }, STRUCTURED_CLIENT.clientCapabilities],
    [
      'a run id past 128 characters',
      { sessionId: SESSION, runId: 'r'.repeat(129) },
      STRUCTURED_CLIENT.clientCapabilities
    ]
  ])('refuses %s', async (_name, params, clientCapabilities) => {
    streamed([])
    const [reply] = await open(params, { clientKind: 'runtime', clientCapabilities })
    expect(reply?.ok).toBe(false)
    expect(hostCalls.subscribeSubagentTranscript).not.toHaveBeenCalled()
  })
})
