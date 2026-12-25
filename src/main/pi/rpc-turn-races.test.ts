import { afterEach, describe, expect, it, vi } from 'vitest'
import { JsonlRpcTimelineLane } from '../jsonl-rpc/timeline-lane'
import {
  closeProviderTimelineRigs,
  openProviderTimelineRig
} from '../native-chat/agent-session-timeline/provider-timeline-assembler-test-support'
import { PiRpcTurns } from './rpc-turns'
import { PiRpcPromptDelivery } from './rpc-prompt-delivery'

const state = (overrides: Record<string, unknown> = {}) => ({
  sessionFile: '/host/session.jsonl',
  isStreaming: false,
  isCompacting: false,
  pendingMessageCount: 0,
  ...overrides
})
const pending: (() => void)[] = []
afterEach(async () => {
  pending.splice(0).forEach((end) => end())
  await closeProviderTimelineRigs()
  vi.useRealTimers()
})

async function setup(request = vi.fn(async (_command: string): Promise<unknown> => state())) {
  const rig = await openProviderTimelineRig({ agent: 'pi', sessionId: 'session-timeline' })
  const accepted = vi.fn(),
    failed = vi.fn(),
    idle = vi.fn(),
    settled = vi.fn()
  const lane = new JsonlRpcTimelineLane({
    sink: rig.sink,
    sessionId: 'session-timeline',
    agent: 'pi',
    generation: 'generation-1',
    namespace: 'session-timeline',
    pauseReading: vi.fn(),
    resumeReading: vi.fn(),
    onInputAccepted: accepted,
    onFailed: failed
  })
  const send = vi.fn(async (_frame: Record<string, unknown>) => {})
  const turns = new PiRpcTurns({
    lane,
    generation: 'generation-1',
    send,
    request,
    settled,
    failed,
    idle
  })
  pending.push(() => {
    turns.end()
    lane.dispose()
  })
  const start = async () => {
    await turns.submit('send-1', 100, { type: 'prompt', message: 'hello' })
    turns.receive({ type: 'agent_start' })
  }
  const flush = async () => {
    await Promise.resolve()
    await Promise.resolve()
    lane.flush()
  }
  return { rig, lane, turns, request, accepted, failed, idle, settled, start, flush, send }
}

/** A child whose idle answers the test gives one by one. */
async function setupHeld() {
  const answers: ((value: unknown) => void)[] = []
  const request = vi.fn(
    (_command: string) => new Promise<unknown>((resolve) => answers.push(resolve))
  )
  const h = await setup(request)
  const answer = async (index: number, overrides: Record<string, unknown> = {}) => {
    answers[index]?.(state(overrides))
    await h.flush()
  }
  const settle = async () => {
    h.turns.receive({ type: 'agent_settled' })
    await h.flush()
  }
  const states = async () => (await h.rig.turns()).map((turn) => turn.state)
  return { ...h, answers, answer, settle, states }
}

const extensionMessage = {
  type: 'message_end',
  message: { role: 'custom', customType: 'note', content: 'x' }
}
const promptReply = { type: 'response', command: 'prompt', success: true }

describe('Pi turn settlement races', () => {
  it.each([
    ['No API key found for anthropic', 'notSignedIn'],
    ['No API key found elsewhere', 'providerRejected'],
    ['Rate limit exceeded', 'providerRejected'],
    ['Network connection failed', 'providerRejected']
  ] as const)('keeps accepted-turn failure classification: %s', async (detail, kind) => {
    const h = await setup()
    await h.start()
    h.turns.receive({
      type: 'message_end',
      message: {
        role: 'assistant',
        content: [],
        stopReason: 'error',
        errorMessage: detail
      }
    })
    h.turns.receive({ type: 'agent_settled' })
    await h.flush()
    const errors = (await h.rig.rows()).flatMap(({ body }) =>
      body.kind === 'status' && body.failure ? [body] : []
    )
    expect(errors).toHaveLength(1)
    expect(errors[0]?.failure).toMatchObject({ kind, detail: { text: detail, audience: 'person' } })
    expect(errors[0]?.text).toContain(detail)
    if (kind === 'notSignedIn') {
      expect(errors[0]?.text).toContain('`/login`')
    }
  })
  it('tells of a stop before Pi answers it, and only about the turn it stopped', async () => {
    const h = await setup()
    await h.start()
    const { stopSignal } = h.turns
    expect(stopSignal.aborted).toBe(false)
    h.turns.stop()
    expect(stopSignal.aborted).toBe(true)
    h.turns.receive({ type: 'agent_settled' })
    await h.flush()
    expect((await h.rig.turns())[0]?.state).toBe('interrupted')
    await h.turns.submit('send-2', 200, { type: 'prompt', message: 'go on' })
    h.turns.receive({ type: 'agent_start' })
    expect(h.turns.stopSignal.aborted).toBe(false)
  })
  it('chooses steering after asynchronous dispatch admission finishes', async () => {
    const h = await setup()
    await h.turns.submit('first', 1, { type: 'prompt', message: 'first' })
    const gate = Promise.withResolvers<void>()
    const second = h.turns.submit(
      'second',
      2,
      { type: 'prompt', message: 'second', streamingBehavior: 'followUp' },
      () => gate.promise
    )
    h.turns.receive({ type: 'agent_start' })
    gate.resolve()
    await second
    expect(h.send.mock.calls[1]?.[0]).toMatchObject({
      message: 'second',
      streamingBehavior: 'steer'
    })
  })
  it('waits for agent_settled and a host idle probe after agent_end', async () => {
    const h = await setup()
    await h.start()
    h.turns.receive({ type: 'agent_end' })
    await h.flush()
    expect(h.request).not.toHaveBeenCalled()
    expect(h.idle).not.toHaveBeenCalled()
    expect(await h.rig.turns()).toHaveLength(1)
    expect((await h.rig.turns())[0]?.state).toBe('running')
    h.turns.receive({ type: 'agent_settled' })
    await h.flush()
    expect(h.request).toHaveBeenCalledWith('get_state')
    expect((await h.rig.turns())[0]?.outcome).toBe('success')
    expect(h.idle).toHaveBeenCalledTimes(1)
  })

  it('invalidates an old idle probe when detached compaction starts after settlement', async () => {
    let release: ((value: unknown) => void) | undefined
    const request = vi.fn(
      (_command: string) =>
        new Promise<unknown>((resolve) => {
          release = resolve
        })
    )
    const h = await setup(request)
    await h.start()
    h.turns.receive({ type: 'agent_settled' })
    await Promise.resolve()
    expect(request).toHaveBeenCalledTimes(1)
    h.turns.receive({ type: 'auto_compaction_start' })
    release?.(state())
    await h.flush()
    expect(h.idle).not.toHaveBeenCalled()
    expect((await h.rig.turns())[0]?.state).toBe('running')
    h.turns.receive({ type: 'auto_compaction_end' })
    await Promise.resolve()
    expect(request.mock.calls.filter(([command]) => command === 'get_state')).toHaveLength(2)
    release?.(state())
    await h.flush()
    expect((await h.rig.turns())[0]?.outcome).toBe('success')
  })

  it('keeps a busy generation open and rejects a probe made stale by new activity', async () => {
    let release: ((value: unknown) => void) | undefined
    const request = vi.fn(
      (_command: string) =>
        new Promise<unknown>((resolve) => {
          release = resolve
        })
    )
    const h = await setup(request)
    await h.start()
    h.turns.receive({ type: 'agent_settled' })
    await Promise.resolve()
    release?.(state({ isStreaming: true }))
    await h.flush()
    expect(h.idle).not.toHaveBeenCalled()
    h.turns.receive({ type: 'agent_settled' })
    await Promise.resolve()
    h.turns.receive({ type: 'message_update', message: { role: 'assistant', content: [] } })
    release?.(state())
    await h.flush()
    expect(h.idle).not.toHaveBeenCalled()
    h.turns.receive({ type: 'agent_settled' })
    await Promise.resolve()
    release?.(state())
    await h.flush()
    expect((await h.rig.turns())[0]?.outcome).toBe('success')
  })

  it('ends a settled run when the next starts, and ignores its late idle answers', async () => {
    const h = await setupHeld()
    await h.start()
    await h.settle()
    h.turns.receive(extensionMessage)
    await h.flush()
    h.turns.receive({ type: 'agent_start' })
    await h.answer(0)
    await h.answer(1)
    expect(await h.states()).toEqual(['completed', 'running'])
    expect(h.idle).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['an extension’s message', extensionMessage],
    [
      'a tool report',
      { type: 'tool_execution_end', toolCallId: 'late', toolName: 'bash', result: { content: [] } }
    ]
  ])('still ends a settled run after %s beats the idle answer', async (_name, frame) => {
    const h = await setupHeld()
    await h.start()
    await h.settle()
    h.turns.receive(frame)
    await h.flush()
    await h.answer(0)
    expect(await h.states()).toEqual(['running'])
    await h.answer(1)
    expect(await h.states()).toEqual(['completed'])
    const tools = (await h.rig.rows()).filter((row) => row.body.kind === 'tool-call')
    expect(tools.map((row) => row.turnScope?.kind)).toEqual(tools.map(() => 'turn'))
  })

  it('checks a settled run again once Pi answers a send written ahead of the idle answer', async () => {
    const h = await setupHeld()
    await h.start()
    h.turns.receive(promptReply)
    await h.settle()
    await h.turns.submit('send-2', 101, { type: 'prompt', message: '/review' })
    await h.flush()
    await h.answer(0)
    // Asking now could end the turn under a dialog the send raises before Pi answers it.
    expect(h.answers).toHaveLength(1)
    h.turns.receive(promptReply)
    await h.flush()
    await h.answer(1)
    expect(await h.states()).toEqual(['completed'])
  })

  it('asks again while Pi still reports a settled run as busy', async () => {
    const h = await setupHeld()
    await h.start()
    await h.settle()
    await h.answer(0, { pendingMessageCount: 1 })
    await vi.waitFor(() => expect(h.answers).toHaveLength(2))
    await h.answer(1)
    expect(await h.states()).toEqual(['completed'])
  })

  it.each([
    ['an automatic retry', [{ type: 'agent_end' }, { type: 'auto_retry_start' }]],
    [
      'a compaction that retries',
      [
        { type: 'agent_settled' },
        { type: 'auto_compaction_start' },
        { type: 'auto_compaction_end', willRetry: true }
      ]
    ]
  ])('keeps one turn for a run that goes on after %s', async (_name, frames) => {
    const h = await setup()
    await h.start()
    for (const frame of frames) {
      h.turns.receive(frame)
    }
    await h.flush()
    h.turns.receive({ type: 'agent_start' })
    await h.flush()
    expect((await h.rig.turns()).map((turn) => turn.state)).toEqual(['running'])
  })

  it('settles a provider-handled local command without agent events', async () => {
    const h = await setup()
    await h.turns.submit('local-command', 100, { type: 'prompt', message: '/help' })
    h.turns.receive({
      type: 'response',
      command: 'prompt',
      success: true,
      data: { disposition: 'handled', agentInvoked: false }
    })
    await h.flush()
    expect(h.accepted).toHaveBeenCalledWith('local-command')
    expect((await h.rig.turns())[0]?.outcome).toBe('success')
    expect(h.idle).toHaveBeenCalledTimes(1)
  })

  it('keeps exhausted auto retry as failure, while successful retry clears it', async () => {
    for (const succeeded of [false, true]) {
      const h = await setup()
      await h.start()
      h.turns.receive({
        type: 'message_end',
        message: {
          role: 'assistant',
          content: [],
          stopReason: 'error',
          errorMessage: 'provider failed'
        }
      })
      h.turns.receive({ type: 'auto_retry_start' })
      h.turns.receive({ type: 'auto_retry_end', success: succeeded })
      if (succeeded) {
        h.turns.receive({
          type: 'message_end',
          message: { role: 'assistant', content: [], stopReason: 'stop' }
        })
      }
      h.turns.receive({ type: 'agent_settled' })
      await h.flush()
      expect((await h.rig.turns())[0]?.outcome).toBe(succeeded ? 'success' : 'failure')
    }
  })
})

describe('Pi prompt acknowledgement retries', () => {
  it('retries only the exact transient auth prefix eight times at 250 ms', async () => {
    vi.useFakeTimers()
    const send = vi.fn(async () => {})
    const settled = vi.fn()
    const delivery = new PiRpcPromptDelivery({
      send,
      settled,
      accepted: vi.fn(),
      commandOnly: vi.fn(),
      rejectedAfterAcceptance: vi.fn(),
      failed: vi.fn()
    })
    await delivery.submit('send-1', 100, { type: 'prompt', message: 'hello' })
    for (let attempt = 0; attempt < 8; attempt++) {
      delivery.reply({
        type: 'response',
        command: 'prompt',
        success: false,
        error: 'No API key found for provider'
      })
      await vi.advanceTimersByTimeAsync(249)
      expect(send).toHaveBeenCalledTimes(attempt + 1)
      await vi.advanceTimersByTimeAsync(1)
      expect(send).toHaveBeenCalledTimes(attempt + 2)
    }
    delivery.reply({
      type: 'response',
      command: 'prompt',
      success: false,
      error: 'No API key found for provider'
    })
    await vi.advanceTimersByTimeAsync(250)
    expect(send).toHaveBeenCalledTimes(9)
    expect(settled).toHaveBeenCalledWith('send-1', expect.objectContaining({ state: 'rejected' }))
    await delivery.submit('send-2', 101, { type: 'prompt', message: 'again' })
    delivery.reply({
      type: 'response',
      command: 'prompt',
      success: false,
      error: 'No API key found elsewhere'
    })
    await vi.advanceTimersByTimeAsync(250)
    expect(send).toHaveBeenCalledTimes(10)
    delivery.end()
  })
})
