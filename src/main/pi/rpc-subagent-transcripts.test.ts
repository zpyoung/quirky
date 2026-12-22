import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SubagentTranscriptFrame } from '../../shared/agent-session-subagent-transcript'
import { MOBILE_BRIDGE_MAX_FRAME_BYTES } from '../../shared/mobile-bridge-frame-bytes'
import { JsonlRpcResponseError } from '../jsonl-rpc/peer'
import { JOURNAL_RUNNING_PREVIEW_LIMITS } from '../native-chat/agent-session-journal/journal-payload-bounds'
import { closePiRpcAdapterFixtures, sessionId, setup } from './rpc-session-adapter.test-fixture'
import { PI_RPC_SUBAGENT_END_DELAY_MS, PiRpcSubagentTranscripts } from './rpc-subagent-transcripts'

afterEach(async () => {
  vi.useRealTimers()
  await closePiRpcAdapterFixtures()
})

function harness(finished = false) {
  const request = vi.fn(async (_command: string, _params: Record<string, unknown>) => ({}))
  const transcripts = new PiRpcSubagentTranscripts({
    request,
    hasFinished: () => finished,
    diagnostic: vi.fn()
  })
  const frames: SubagentTranscriptFrame[] = []
  const listen = (frame: SubagentTranscriptFrame) => frames.push(frame)
  return { transcripts, request, frames, listen }
}
const entries = {
  type: 'subagent_entries',
  runId: 'call_1',
  reset: true,
  messages: [
    { role: 'user', content: 'audit', timestamp: 5 },
    { role: 'assistant', content: [{ type: 'toolCall' }] },
    { role: 'compactionSummary', summary: 'earlier work', tokensBefore: 10 }
  ]
}
const events = (...list: unknown[]) => ({ type: 'subagent_events', runId: 'call_1', events: list })

describe('Pi subagent transcripts', () => {
  it('forwards saved messages and the text still streaming', async () => {
    const h = harness()
    const stream = await h.transcripts.subscribe('call_1', h.listen)
    h.transcripts.receive(entries)
    h.transcripts.receive(
      events(
        { type: 'message_start', message: { role: 'assistant', content: [] } },
        { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'No ' } },
        { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'issue' } }
      )
    )
    h.transcripts.receive(events({ type: 'message_end' }))
    expect(h.frames).toEqual([
      {
        type: 'entries',
        reset: true,
        messages: [
          { role: 'user', text: 'audit', at: 5 },
          { role: 'compactionSummary', text: 'earlier work' }
        ]
      },
      { type: 'streaming', text: 'No issue' },
      { type: 'streaming', text: '' }
    ])
    await stream.unsubscribe()
    expect(h.request.mock.calls).toEqual([
      ['subagent_subscribe', { runId: 'call_1' }],
      ['subagent_unsubscribe', { runId: 'call_1' }]
    ])
  })

  it('subscribes again for a second listener, so it gets the run from the start', async () => {
    const h = harness()
    const first = await h.transcripts.subscribe('call_1', h.listen)
    await h.transcripts.subscribe('call_1', vi.fn())
    await first.unsubscribe()
    expect(h.request.mock.calls.map(([command]) => command)).toEqual([
      'subagent_subscribe',
      'subagent_unsubscribe',
      'subagent_subscribe'
    ])
  })

  it('refuses a ninth stream', async () => {
    const h = harness()
    for (let run = 0; run < 8; run += 1) {
      await h.transcripts.subscribe(`call_${run}`, h.listen)
    }
    await expect(h.transcripts.subscribe('call_8', h.listen)).rejects.toThrow(
      'subagent_stream_limit'
    )
  })

  it('says the agent has no streams when it rejects the command, and frees the slot', async () => {
    const h = harness()
    h.request.mockRejectedValue(new JsonlRpcResponseError('subagent_subscribe', 'Unknown command'))
    for (let attempt = 0; attempt < 9; attempt += 1) {
      await expect(h.transcripts.subscribe(`call_${attempt}`, h.listen)).rejects.toThrow(
        'subagent_stream_unsupported'
      )
    }
  })

  it('closes at the agent a subscribe that failed, ahead of a new one for the run', async () => {
    const h = harness()
    h.request
      .mockRejectedValueOnce(new Error('Agent did not answer subagent_subscribe in time'))
      .mockRejectedValueOnce(new Error('unsubscribe unanswered'))
    let again: Promise<unknown> | undefined

    await h.transcripts.subscribe('call_1', vi.fn()).catch(() => {
      again = h.transcripts.subscribe('call_1', h.listen)
    })
    await again
    h.transcripts.receive(entries)

    expect(h.request.mock.calls.map(([command]) => command)).toEqual([
      'subagent_subscribe',
      'subagent_unsubscribe',
      'subagent_subscribe'
    ])
    expect(h.frames.map((frame) => frame.type)).toEqual(['entries'])
  })

  it('leaves the stream open at the agent while another listener holds it', async () => {
    const h = harness()
    let fail = (_error: Error): void => {}
    h.request.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          fail = reject
        })
    )
    const slow = h.transcripts.subscribe('call_1', vi.fn())
    await h.transcripts.subscribe('call_1', h.listen)

    fail(new Error('Agent did not answer subagent_subscribe in time'))
    await expect(slow).rejects.toThrow('in time')

    expect(h.request.mock.calls.map(([command]) => command)).toEqual([
      'subagent_subscribe',
      'subagent_unsubscribe',
      'subagent_subscribe'
    ])
  })

  it.each([
    ['subscribe', 'subagent_subscribe', 5],
    ['unsubscribe', 'subagent_unsubscribe', 4]
  ])(
    'subscribes once more for the first listener when a second one’s %s fails',
    async (_step, failing, requests) => {
      const h = harness()
      await h.transcripts.subscribe('call_1', h.listen)
      let failed = false
      h.request.mockImplementation(async (command) => {
        if (command === failing && !failed) {
          failed = true
          throw new Error(`Agent did not answer ${command} in time`)
        }
        return {}
      })
      const late = vi.fn()
      await expect(h.transcripts.subscribe('call_1', late)).rejects.toThrow('in time')

      await vi.waitFor(() => expect(h.request).toHaveBeenCalledTimes(requests))
      expect(h.request.mock.calls.at(-1)).toEqual(['subagent_subscribe', { runId: 'call_1' }])
      h.transcripts.receive(entries)
      expect(h.frames.map((frame) => frame.type)).toEqual(['entries'])
      expect(late).not.toHaveBeenCalled()
    }
  )

  it.each([
    ['rejects it', new JsonlRpcResponseError('subagent_subscribe', 'no such run')],
    ['does not answer', new Error('Agent did not answer subagent_subscribe in time')]
  ])(
    'ends the stream for the first listener when the agent %s again, and tries no more',
    async (_name, failure) => {
      const h = harness()
      await h.transcripts.subscribe('call_1', h.listen)
      h.request.mockImplementation(async (command) => {
        if (command === 'subagent_subscribe') {
          throw failure
        }
        return {}
      })
      await expect(h.transcripts.subscribe('call_1', vi.fn())).rejects.toThrow()

      await vi.waitFor(() =>
        expect(h.frames).toEqual([{ type: 'ended', reason: 'session-closed' }])
      )
      expect(h.request.mock.calls.map(([command]) => command)).toEqual([
        'subagent_subscribe',
        'subagent_unsubscribe',
        'subagent_subscribe',
        'subagent_unsubscribe',
        'subagent_subscribe',
        'subagent_unsubscribe'
      ])
      h.transcripts.receive(entries)
      expect(h.frames).toHaveLength(1)
    }
  )

  it('leaves a failed restore to a listener that joined during it', async () => {
    const h = harness()
    await h.transcripts.subscribe('call_1', h.listen)
    let fail = (_error: Error): void => {}
    h.request
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(new Error('join unanswered'))
      .mockResolvedValueOnce({})
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            fail = reject
          })
      )
    await expect(h.transcripts.subscribe('call_1', vi.fn())).rejects.toThrow('join unanswered')
    await vi.waitFor(() => expect(h.request).toHaveBeenCalledTimes(5))

    const third: SubagentTranscriptFrame[] = []
    await h.transcripts.subscribe('call_1', (frame) => third.push(frame))
    fail(new Error('restore unanswered'))
    await new Promise((resolve) => setImmediate(resolve))
    h.transcripts.receive(entries)

    expect(h.frames.map((frame) => frame.type)).toEqual(['entries'])
    expect(third.map((frame) => frame.type)).toEqual(['entries'])
  })

  it('tells subscribers a settled run ended, after its entries', async () => {
    vi.useFakeTimers()
    const h = harness(true)
    await h.transcripts.subscribe('call_1', h.listen)
    h.transcripts.receive(entries)
    expect(h.frames.map((frame) => frame.type)).toEqual(['entries'])
    vi.advanceTimersByTime(PI_RPC_SUBAGENT_END_DELAY_MS)
    expect(h.frames.at(-1)).toEqual({ type: 'ended', reason: 'finished' })
  })

  it('gives a listener joining after the end a stream and an end of its own', async () => {
    vi.useFakeTimers()
    const h = harness(true)
    await h.transcripts.subscribe('call_1', h.listen)
    h.transcripts.receive(entries)
    vi.advanceTimersByTime(PI_RPC_SUBAGENT_END_DELAY_MS)
    const late: SubagentTranscriptFrame[] = []
    await h.transcripts.subscribe('call_1', (frame) => late.push(frame))
    h.transcripts.receive(entries)
    vi.advanceTimersByTime(PI_RPC_SUBAGENT_END_DELAY_MS)
    expect(late.map((frame) => frame.type)).toEqual(['entries', 'ended'])
    expect(h.frames.map((frame) => frame.type)).toEqual(['entries', 'ended'])
  })

  it('gives a listener joining just before the end time to hear the run again', async () => {
    vi.useFakeTimers()
    const h = harness(true)
    await h.transcripts.subscribe('call_1', vi.fn())
    h.transcripts.receive(entries)
    vi.advanceTimersByTime(PI_RPC_SUBAGENT_END_DELAY_MS - 1)
    await h.transcripts.subscribe('call_1', h.listen)
    vi.advanceTimersByTime(1)
    h.transcripts.receive(entries)
    vi.advanceTimersByTime(PI_RPC_SUBAGENT_END_DELAY_MS)
    expect(h.frames.map((frame) => frame.type)).toEqual(['entries', 'ended'])
  })

  it('frees a finished run’s slot and closes it at the agent, once', async () => {
    vi.useFakeTimers()
    const h = harness(true)
    const streams: { unsubscribe(): Promise<void> }[] = []
    for (let run = 0; run < 8; run += 1) {
      streams.push(await h.transcripts.subscribe(`call_${run}`, h.listen))
      h.transcripts.finish(`call_${run}`)
    }
    vi.advanceTimersByTime(PI_RPC_SUBAGENT_END_DELAY_MS)
    await h.transcripts.subscribe('call_8', h.listen)
    await streams[0]?.unsubscribe()
    await streams[0]?.unsubscribe()
    expect(
      h.request.mock.calls.filter(([command]) => command === 'subagent_unsubscribe')
    ).toHaveLength(8)
    expect(h.request).toHaveBeenCalledWith('subagent_unsubscribe', { runId: 'call_0' })
  })

  it('cuts streaming text at its limit, says so, and stops resending it', async () => {
    const h = harness()
    await h.transcripts.subscribe('call_1', h.listen)
    const delta = (text: string) =>
      h.transcripts.receive(
        events({
          type: 'message_update',
          assistantMessageEvent: { type: 'text_delta', delta: text }
        })
      )
    const limit = JOURNAL_RUNNING_PREVIEW_LIMITS.inlineHeadBytes
    delta('a'.repeat(limit))
    delta('b')
    delta('c')
    h.transcripts.receive(events({ type: 'message_end' }))
    delta('next')
    expect(h.frames).toEqual([
      { type: 'streaming', text: 'a'.repeat(limit) },
      { type: 'streaming', text: `${'a'.repeat(limit)}\n[Quirky: output truncated]` },
      { type: 'streaming', text: '' },
      { type: 'streaming', text: 'next' }
    ])
  })

  it.each([
    ['plain text', 'a'],
    ['text that escapes to six times its size', '\u001b']
  ])('cuts one message of %s to fit a frame, and says so', async (_name, unit) => {
    const h = harness()
    await h.transcripts.subscribe('call_1', h.listen)
    h.transcripts.receive({
      ...entries,
      messages: [{ role: 'assistant', content: unit.repeat(5 * 1024 * 1024) }]
    })
    expect(h.frames).toHaveLength(1)
    expect(Buffer.byteLength(JSON.stringify(h.frames[0]))).toBeLessThan(
      MOBILE_BRIDGE_MAX_FRAME_BYTES
    )
    const [frame] = h.frames
    const text = frame?.type === 'entries' ? frame.messages[0]?.text : ''
    expect(text?.startsWith(unit)).toBe(true)
    expect(text).toContain(`[Quirky: output truncated — ${5 * 1024 * 1024} bytes total`)
  })

  it.each([true, false])(
    'splits many entries over frames that only append after a reset of %s',
    async (reset) => {
      const h = harness()
      await h.transcripts.subscribe('call_1', h.listen)
      const messages = Array.from({ length: 100 }, (_, index) => ({
        role: 'assistant',
        content: `${index}:${'a'.repeat(100 * 1024)}`
      }))
      h.transcripts.receive({ ...entries, reset, messages })
      const frames = h.frames.flatMap((frame) => (frame.type === 'entries' ? [frame] : []))
      expect(frames.length).toBeGreaterThan(1)
      for (const frame of frames) {
        expect(Buffer.byteLength(JSON.stringify(frame))).toBeLessThan(MOBILE_BRIDGE_MAX_FRAME_BYTES)
      }
      expect(frames.map((frame) => frame.reset)).toEqual(
        frames.map((_, index) => index === 0 && reset)
      )
      expect(frames.flatMap((frame) => frame.messages.map((message) => message.text))).toEqual(
        messages.map((message) => message.content)
      )
    }
  )

  it('ends every stream when the chat’s child exits, and at rest', async () => {
    const h = await setup()
    const frames: SubagentTranscriptFrame[] = []
    const onFrame = (frame: SubagentTranscriptFrame) => frames.push(frame)
    await h.adapter.subscribeSubagentTranscript({ sessionId, runId: 'call_1', onFrame })
    const subscribed = h.connection.requests.indexOf('subagent_subscribe')
    expect(h.connection.requestParams[subscribed]).toEqual({ runId: 'call_1' })
    h.connection.receive(entries)
    h.connection.exit()
    await h.adapter.drainObservedExits()
    await h.adapter.subscribeSubagentTranscript({ sessionId, runId: 'call_2', onFrame })
    expect(frames.map((frame) => (frame.type === 'ended' ? frame.reason : frame.type))).toEqual([
      'entries',
      'session-closed',
      'session-closed'
    ])
  })
})
