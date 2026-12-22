import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SubagentTranscriptFrame } from '../../../shared/agent-session-subagent-transcript'
import type { StructuredAgentSessionAdapter } from './structured-agent-session-adapter'
import { HOST_TEST_SESSION as SESSION } from './structured-agent-session-host-test-data'
import { exitChild } from './structured-agent-session-leftover-settlement.test-fixture'
import {
  createQueuedMessageTestRig,
  eventually,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'

type Subscribe = NonNullable<StructuredAgentSessionAdapter['subscribeSubagentTranscript']>

let rig: QueuedMessageTestRig | undefined

afterEach(async () => {
  await rig?.dispose()
  rig = undefined
  vi.restoreAllMocks()
})

/** A real host whose adapter records each transcript subscription it was asked for. */
async function transcripts(accept: 'accept' | 'reject' | 'absent' = 'accept') {
  rig = await createQueuedMessageTestRig()
  const current = rig
  const asked: { runId: string; onFrame: (frame: SubagentTranscriptFrame) => void }[] = []
  const unsubscribe = vi.fn(async () => {})
  const subscribe: Subscribe = async ({ runId, onFrame }) => {
    if (accept === 'reject') {
      throw new Error('unknown command')
    }
    asked.push({ runId, onFrame })
    return { unsubscribe }
  }
  if (accept !== 'absent') {
    current.host.deps.adapter.subscribeSubagentTranscript = subscribe
  }
  const open = (runId: string) => {
    const frames: SubagentTranscriptFrame[] = []
    const close = current.host.subscribeSubagentTranscript({
      sessionId: SESSION,
      runId,
      onFrame: (frame) => frames.push(frame)
    })
    return { frames, close }
  }
  return { current, asked, unsubscribe, open }
}

const ENTRIES: SubagentTranscriptFrame = {
  type: 'entries',
  reset: true,
  messages: [{ role: 'assistant', text: 'looking' }]
}

describe('subagent transcript streams', () => {
  it('forwards frames until the stream is closed, and journals none of them', async () => {
    const { current, asked, unsubscribe, open } = await transcripts()
    const stream = open('run-1')
    const close = await stream.close
    const before = (await current.host.journalSnapshot(SESSION)).cursor

    asked[0]!.onFrame(ENTRIES)
    close()
    close()
    asked[0]!.onFrame({ type: 'streaming', text: 'late' })

    expect(stream.frames).toEqual([ENTRIES])
    expect(unsubscribe).toHaveBeenCalledTimes(1)
    expect((await current.host.journalSnapshot(SESSION)).cursor).toEqual(before)
  })

  it('refuses a ninth stream until one of the eight ends', async () => {
    const { asked, open } = await transcripts()
    const closes = await Promise.all(
      Array.from({ length: 8 }, (_, index) => open(`run-${index}`).close)
    )
    await expect(open('run-8').close).rejects.toThrow('subagent_stream_limit')

    closes[0]!()
    await open('run-8').close
    await expect(open('run-9').close).rejects.toThrow('subagent_stream_limit')

    asked[1]!.onFrame({ type: 'ended', reason: 'finished' })
    await open('run-9').close
  })

  it.each(['reject', 'absent'] as const)(
    'answers an agent whose adapter will %s the stream as unsupported',
    async (answer) => {
      const { open } = await transcripts(answer)
      await expect(open('run-1').close).rejects.toThrow('subagent_stream_unsupported')
    }
  )

  it('ends and unsubscribes every stream when the agent exits', async () => {
    const { current, unsubscribe, open } = await transcripts()
    await current.workingSend()
    const stream = open('run-1')
    await stream.close

    await exitChild(current)

    await eventually(() =>
      expect(stream.frames).toEqual([{ type: 'ended', reason: 'session-closed' }])
    )
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  })

  it('tells a chat with no agent running that its session is closed, and starts none', async () => {
    const { current, asked, open } = await transcripts()
    await current.host.close(SESSION, 'evict')
    const stream = open('run-1')
    await stream.close
    expect(stream.frames).toEqual([{ type: 'ended', reason: 'session-closed' }])
    expect(asked).toEqual([])
    expect(current.host.loadedSessionIds()).toEqual([])
  })
})
