import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeRpcSubscriptionHandlers } from './runtime-rpc-subscribe'

const mocks = vi.hoisted(() => ({ subscribe: vi.fn() }))

vi.mock('./runtime-rpc-subscribe', () => ({ subscribeRuntimeRpc: mocks.subscribe }))

import {
  SUBAGENT_TRANSCRIPT_MAX_MESSAGES,
  SUBAGENT_TRANSCRIPT_MAX_TEXT_LENGTH,
  openStructuredSubagentTranscript,
  type StructuredSubagentTranscript
} from './structured-agent-session-subagent-transcript-client'

let handlers: RuntimeRpcSubscriptionHandlers
const unsubscribe = vi.fn()

function open() {
  const seen: StructuredSubagentTranscript[] = []
  const stream = openStructuredSubagentTranscript({
    target: { kind: 'local' },
    sessionId: 'session',
    runId: 'run-1',
    onChange: (transcript) => seen.push(transcript)
  })
  return { stream, seen }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('subagent transcript client', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.subscribe.mockImplementation(async (_target, _method, _params, given) => {
      handlers = given
      return { unsubscribe }
    })
  })

  it('subscribes to the run and keeps its messages, streaming text last', () => {
    const { seen } = open()
    expect(mocks.subscribe).toHaveBeenCalledWith(
      { kind: 'local' },
      'agentSession.subscribeSubagentTranscript',
      { sessionId: 'session', runId: 'run-1' },
      expect.anything()
    )

    handlers.onEvent({ type: 'entries', reset: true, messages: [{ role: 'user', text: 'look' }] })
    handlers.onEvent({ type: 'streaming', text: 'Look' })
    handlers.onEvent({ type: 'streaming', text: 'Looking' })
    expect(seen.at(-1)).toEqual({
      state: 'live',
      messages: [
        { role: 'user', text: 'look' },
        { role: 'assistant', text: 'Looking' }
      ]
    })

    handlers.onEvent({
      type: 'entries',
      reset: false,
      messages: [{ role: 'assistant', text: 'Done.' }]
    })
    handlers.onEvent({ type: 'streaming', text: '' })
    expect(seen.at(-1)?.messages.map((message) => message.text)).toEqual(['look', 'Done.'])
  })

  const entries = (texts: string[], reset = false) =>
    handlers.onEvent({
      type: 'entries',
      reset,
      messages: texts.map((text) => ({ role: 'assistant', text }))
    })

  it('keeps the newest messages up to the count, the streaming one among them', () => {
    const { seen } = open()
    const count = SUBAGENT_TRANSCRIPT_MAX_MESSAGES
    entries(
      Array.from({ length: count }, (_, index) => `message ${index}`),
      true
    )
    entries(['newer'])
    expect(seen.at(-1)?.messages).toHaveLength(count)
    expect(seen.at(-1)?.messages[0]?.text).toBe('message 1')

    handlers.onEvent({ type: 'streaming', text: 'typing' })

    expect(seen.at(-1)?.messages).toHaveLength(count)
    expect(seen.at(-1)?.messages[0]?.text).toBe('message 2')
    expect(seen.at(-1)?.messages.at(-1)?.text).toBe('typing')
  })

  it('drops the oldest messages once their text passes the size limit', () => {
    const { seen } = open()
    const half = SUBAGENT_TRANSCRIPT_MAX_TEXT_LENGTH / 2 - 'assistant'.length
    entries(['a'.repeat(half), 'b'.repeat(half)], true)
    expect(seen.at(-1)?.messages).toHaveLength(2)

    entries(['c'])

    expect(seen.at(-1)?.messages.map(({ text }) => text[0])).toEqual(['b', 'c'])
  })

  it('keeps the end of a message longer than the size limit', () => {
    const { seen } = open()
    const long = `start${'x'.repeat(SUBAGENT_TRANSCRIPT_MAX_TEXT_LENGTH)}end`
    entries(['before', long], true)

    const [only, ...rest] = seen.at(-1)?.messages ?? []

    expect(rest).toEqual([])
    const room = SUBAGENT_TRANSCRIPT_MAX_TEXT_LENGTH - 'assistant'.length
    expect(only?.text).toHaveLength(room)
    expect(only?.text.endsWith('end')).toBe(true)

    handlers.onEvent({ type: 'streaming', text: long })
    expect(seen.at(-1)?.messages).toHaveLength(1)
    expect(seen.at(-1)?.messages[0]?.text).toHaveLength(room)
  })

  it('counts roles toward the size limit, each cut short', () => {
    const { seen } = open()
    const messages = Array.from({ length: 3 }, () => ({
      role: 'r'.repeat(SUBAGENT_TRANSCRIPT_MAX_TEXT_LENGTH),
      text: 'x'.repeat(SUBAGENT_TRANSCRIPT_MAX_TEXT_LENGTH / 2 - 1)
    }))

    handlers.onEvent({ type: 'entries', reset: true, messages })

    const kept = seen.at(-1)?.messages ?? []
    const length = kept.reduce((sum, { role, text }) => sum + role.length + text.length, 0)
    expect(kept).toHaveLength(1)
    expect(length).toBeLessThanOrEqual(SUBAGENT_TRANSCRIPT_MAX_TEXT_LENGTH)
  })

  it('ignores a frame it cannot read', () => {
    const { seen } = open()
    handlers.onEvent({ type: 'entries' })
    handlers.onEvent('nonsense')
    expect(seen).toEqual([])
  })

  it('stops when the reader closes it, even before the host answered', async () => {
    const { stream, seen } = open()
    stream.close()
    await flush()
    expect(unsubscribe).toHaveBeenCalledTimes(1)
    handlers.onEvent({ type: 'streaming', text: 'late' })
    expect(seen).toEqual([])
  })

  it.each([
    ['finished', 'ended'],
    ['session-closed', 'ended'],
    ['unsupported', 'unsupported']
  ])('closes on an end reported as %s', async (reason, state) => {
    const { seen } = open()
    await flush()
    handlers.onEvent({ type: 'ended', reason })
    expect(seen.at(-1)?.state).toBe(state)
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  })

  it('closes when the connection drops', async () => {
    const { seen } = open()
    await flush()
    handlers.onClose()
    expect(seen.at(-1)?.state).toBe('ended')
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  })

  it.each([
    [{ code: 'method_not_found', message: 'Unknown method' }, 'unsupported'],
    [{ code: 'runtime_error', message: 'subagent_stream_unsupported' }, 'unsupported'],
    [{ code: 'runtime_error', message: 'subagent_stream_limit' }, 'ended']
  ])('reads the refusal %o as %s', async (error, state) => {
    const { seen } = open()
    await flush()
    handlers.onError(error)
    expect(seen.at(-1)?.state).toBe(state)
  })

  it('ends when the subscription cannot be opened', async () => {
    mocks.subscribe.mockRejectedValueOnce(new Error('gone'))
    const { seen } = open()
    await flush()
    expect(seen.at(-1)?.state).toBe('ended')
  })
})
