import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SubagentTranscriptFrame } from '../../shared/agent-session-subagent-transcript'
import { JsonlRpcResponseError } from '../jsonl-rpc/peer'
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

  it('tells subscribers a settled run ended, after its entries', async () => {
    vi.useFakeTimers()
    const h = harness(true)
    await h.transcripts.subscribe('call_1', h.listen)
    h.transcripts.receive(entries)
    expect(h.frames.map((frame) => frame.type)).toEqual(['entries'])
    vi.advanceTimersByTime(PI_RPC_SUBAGENT_END_DELAY_MS)
    expect(h.frames.at(-1)).toEqual({ type: 'ended', reason: 'finished' })
  })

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
