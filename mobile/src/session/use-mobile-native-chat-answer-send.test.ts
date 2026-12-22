// Takeover RPCs have their own send-site integration tests; these fixtures script PTY acknowledgements.
vi.mock('../terminal/worker-terminal-takeover-report', () => ({
  reportWorkerTerminalUserInput: vi.fn()
}))

import { act } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AskAnswerSelection, AskPrompt } from '../../../src/shared/native-chat-ask'
import type { AgentType } from '../../../src/shared/native-chat-types'
import { mountHookAsync } from '../test-support/mounted-react'
import { rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import { markRpcDeliveryUnknown } from '../transport/rpc-delivery-ambiguity'
import type { RpcResponse } from '../transport/types'
import { deferredPromise } from '../test-support/deferred-promise'
import { MOBILE_NATIVE_CHAT_QUESTION_STEP_MS } from './mobile-native-chat-answer-stepping'
import {
  isMobileNativeChatInputStale,
  markMobileNativeChatInputStale,
  resetMobileNativeChatStaleInputForTests
} from './mobile-native-chat-stale-input'
import {
  acquireMobileNativeChatTerminalWrite,
  releaseMobileNativeChatTerminalWrite,
  resetMobileNativeChatTerminalWritesForTests
} from './mobile-native-chat-terminal-write-lock'
import { useMobileNativeChatAnswerSend } from './use-mobile-native-chat-answer-send'
import { useNativeChatAcceptedAction } from './use-native-chat-action-outcomes'

const ACCEPTED = rpcOk({ send: { accepted: true } })
const REJECTED = rpcOk({ send: { accepted: false } })
const UNVERIFIED_FENCE = 'Answer not sent — check chat before retrying'

const TABS_OR_SPACES: AskPrompt = {
  questions: [
    {
      question: 'Tabs or spaces?',
      multiSelect: false,
      options: [{ label: 'Tabs' }, { label: 'Spaces' }]
    }
  ]
}
const TWO_QUESTIONS: AskPrompt = {
  questions: [
    { question: 'q1', multiSelect: false, options: [{ label: 'A' }, { label: 'B' }] },
    { question: 'q2', multiSelect: false, options: [{ label: 'C' }, { label: 'D' }] }
  ]
}
const SECOND_THEN_FIRST = [{ indices: [1] }, { indices: [0] }]

async function mount(agent: AgentType = 'claude') {
  const client = rpcTestClient([])
  client.sendRequest.mockResolvedValue(ACCEPTED)
  const onSendError = vi.fn()
  const onAccepted = vi.fn()
  const hook = await mountHookAsync(
    ({ enabled }: { enabled: boolean }) => {
      const send = useMobileNativeChatAnswerSend({
        client,
        enabled,
        handleRef: { current: 'terminal' },
        deviceTokenRef: { current: 'device' },
        agentRef: { current: agent },
        sessionId: 'session',
        streamIdentity: 'host\0worktree\0tab\0session',
        onSendError
      })
      // The route sends through this wrapper, whose accepted callback retires the error banner.
      const acceptedAnswerAsk = useNativeChatAcceptedAction(send.answerAsk, onAccepted)
      return { ...send, acceptedAnswerAsk }
    },
    { enabled: true }
  )
  return {
    sendRequest: client.sendRequest,
    onSendError,
    onAccepted,
    hook,
    answer: (selections: AskAnswerSelection[], prompt: AskPrompt = TABS_OR_SPACES) =>
      hook.current.answerAsk(prompt, selections),
    pick: (index: number) => hook.current.answerAsk(TABS_OR_SPACES, [{ indices: [index] }]),
    pickAccepted: (index: number) =>
      hook.current.acceptedAnswerAsk(TABS_OR_SPACES, [{ indices: [index] }]),
    writes: () => client.sendRequest.mock.calls.map((call) => call[1])
  }
}

/** Every send stays on the wire until the test settles it. */
function holdSends(sendRequest: Awaited<ReturnType<typeof mount>>['sendRequest']) {
  const sends: ReturnType<typeof deferredPromise<RpcResponse>>[] = []
  sendRequest.mockImplementation(() => {
    const send = deferredPromise<RpcResponse>()
    sends.push(send)
    return send.promise
  })
  return sends
}

/** Starts an answer without awaiting its verdict. */
async function issue(run: () => Promise<boolean>): Promise<{ result: Promise<boolean> }> {
  let result!: Promise<boolean>
  await act(async () => {
    result = run()
    await Promise.resolve()
  })
  return { result }
}

async function settle(run: () => void): Promise<void> {
  await act(async () => {
    run()
    await Promise.resolve()
  })
}

async function runAllTimers(): Promise<void> {
  await act(async () => {
    await vi.runAllTimersAsync()
  })
}

async function advanceOneStep(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(MOBILE_NATIVE_CHAT_QUESTION_STEP_MS)
  })
}

function expectTerminalFree(): void {
  expect(acquireMobileNativeChatTerminalWrite('terminal')).toBe(true)
  releaseMobileNativeChatTerminalWrite('terminal')
}

describe('useMobileNativeChatAnswerSend', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    resetMobileNativeChatStaleInputForTests()
    resetMobileNativeChatTerminalWritesForTests()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  // Spaces is option 2: label text committed Tabs.
  it.each(['claude', 'opencode', 'opencode2'] as const)(
    '%s single-select: sends the picked option number without a trailing Enter',
    async (agent) => {
      const chat = await mount(agent)

      await expect(chat.pick(1)).resolves.toBe(true)
      expect(chat.sendRequest).toHaveBeenCalledTimes(1)
      expect(chat.writes()[0]).toMatchObject({ text: '2', enter: false })
    }
  )

  // Codex ignores pasted labels, while Grok commits them.
  it.each<[string, AgentType, string, boolean]>([
    ['answers OpenClaude asks with Claude selector keystrokes', 'openclaude', '2', false],
    ['submits a Codex answer by option-number keystroke like Claude', 'codex', '2', false],
    [
      'submits a non-selector answer as pasted label text with a single Enter',
      'grok',
      'Spaces',
      true
    ]
  ])('%s', async (_name, agent, text, enter) => {
    const chat = await mount(agent)

    await expect(chat.pick(1)).resolves.toBe(true)
    expect(chat.sendRequest).toHaveBeenCalledTimes(1)
    expect(chat.writes()[0]).toMatchObject({ text, enter })
  })

  it.each(['claude', 'opencode', 'opencode2'] as const)(
    '%s multi-select: toggles option numbers and confirms in paced steps',
    async (agent) => {
      const chat = await mount(agent)
      const prompt: AskPrompt = {
        questions: [
          {
            question: 'Pick fruits',
            multiSelect: true,
            options: [{ label: 'Apple' }, { label: 'Banana' }, { label: 'Cherry' }]
          }
        ]
      }
      const { result } = await issue(() => chat.answer([{ indices: [0, 2] }], prompt))
      expect(chat.sendRequest).toHaveBeenCalledTimes(1)
      expect(chat.writes()[0]).toMatchObject({ text: '1', enter: false })

      for (const [index, text] of ['3', '\x1b[C', '\r'].entries()) {
        await advanceOneStep()
        expect(chat.writes()[index + 1]).toMatchObject({ text, enter: false })
      }
      await expect(result).resolves.toBe(true)
    }
  )

  it.each<[string, AgentType, AskPrompt, AskAnswerSelection[], string[]]>([
    [
      'multi-question: option numbers auto-advance, one final submit Enter',
      'claude',
      TWO_QUESTIONS,
      SECOND_THEN_FIRST,
      ['2', '1', '\r']
    ],
    [
      'free text: opens "Type something", types the sanitized answer, then Enter',
      'claude',
      TABS_OR_SPACES,
      // A newline in raw keystrokes would submit early — must collapse to space.
      [{ indices: [], other: 'zeta\nspaces' }],
      ['3', 'zeta spaces', '\r']
    ],
    [
      'does not send a trailing Enter after Codex submits a multi-question answer',
      'codex',
      TWO_QUESTIONS,
      SECOND_THEN_FIRST,
      ['2', '1']
    ]
  ])('%s', async (_name, agent, prompt, selections, texts) => {
    const chat = await mount(agent)
    const { result } = await issue(() => chat.answer(selections, prompt))
    await runAllTimers()

    await expect(result).resolves.toBe(true)
    expect(chat.writes()).toEqual(
      texts.map((text) => expect.objectContaining({ text, enter: false }))
    )
  })

  it('bounds a stepped answer with one shared budget, crediting back the pacing waits', async () => {
    const chat = await mount()
    chat.sendRequest.mockImplementation(async () => {
      // A slow write must eat into what the rest of the answer has left.
      vi.advanceTimersByTime(6_000)
      return ACCEPTED
    })

    const { result } = await issue(() => chat.answer(SECOND_THEN_FIRST, TWO_QUESTIONS))
    await advanceOneStep()
    await advanceOneStep()

    await expect(result).resolves.toBe(true)
    // 15s total transport minus 6s per write; the 1s pacing steps are added back.
    expect(chat.sendRequest.mock.calls.map((call) => call[2])).toEqual(
      [15_000, 9_000, 3_000].map((timeoutMs) => expect.objectContaining({ timeoutMs }))
    )
  })

  it('clears an orphaned image paste before an answer that commits with Enter (#10228)', async () => {
    const chat = await mount('grok')
    // An earlier image send left its path on this terminal's composer line.
    markMobileNativeChatInputStale('terminal')

    await expect(chat.pick(1)).resolves.toBe(true)
    expect(chat.writes()).toEqual([
      expect.objectContaining({ text: '\x15', enter: false }),
      expect.objectContaining({ text: 'Spaces', enter: true })
    ])
    expect(isMobileNativeChatInputStale('terminal')).toBe(false)
  })

  it('keeps the marker for a selector answer, which cannot submit the composer', async () => {
    const chat = await mount('claude')
    markMobileNativeChatInputStale('terminal')

    await expect(chat.pick(1)).resolves.toBe(true)
    // A live overlay would swallow the clear yet ack it, burning the marker.
    expect(chat.sendRequest).toHaveBeenCalledTimes(1)
    expect(chat.writes()[0]).toMatchObject({ text: '2', enter: false })
    expect(isMobileNativeChatInputStale('terminal')).toBe(true)
  })

  it('does not answer when the healing clear is rejected, keeping the marker', async () => {
    const chat = await mount('grok')
    chat.sendRequest.mockResolvedValue(REJECTED)
    markMobileNativeChatInputStale('terminal')

    await expect(chat.pick(1)).resolves.toBe(false)
    // Only the clear was attempted; the answer must not ride on a dirty line.
    expect(chat.sendRequest).toHaveBeenCalledTimes(1)
    expect(chat.writes()[0]).toMatchObject({ text: '\x15', enter: false })
    expect(chat.onSendError).toHaveBeenCalledWith('Answer not sent')
    expect(isMobileNativeChatInputStale('terminal')).toBe(true)
  })

  it.each([
    {
      name: 'stops at the first rejected write and reports failure',
      reply: async () => REJECTED,
      message: 'Answer not sent'
    },
    {
      name: 'reports an ambiguous write as unconfirmed instead of a definite failure',
      reply: async () => {
        throw markRpcDeliveryUnknown(new Error('Connection closed'))
      },
      message: 'Answer unconfirmed — check chat before retrying'
    }
  ])('$name', async ({ reply, message }) => {
    const chat = await mount()
    chat.sendRequest.mockImplementation(reply)

    await expect(chat.pick(1)).resolves.toBe(false)
    expect(chat.sendRequest).toHaveBeenCalledTimes(1)
    expect(chat.onSendError).toHaveBeenCalledWith(message)
  })

  it('does not call a budget-truncated multi-question answer a definite non-send', async () => {
    const chat = await mount()
    chat.sendRequest.mockImplementation(async () => {
      // The first group lands, then the shared budget is gone before the next write.
      vi.advanceTimersByTime(16_000)
      return ACCEPTED
    })

    const { result } = await issue(() => chat.answer(SECOND_THEN_FIRST, TWO_QUESTIONS))
    await runAllTimers()

    await expect(result).resolves.toBe(false)
    expect(chat.onSendError).toHaveBeenCalledWith('Answer partly sent — check chat before retrying')
  })

  it('rejects an empty selection without writing anything', async () => {
    const chat = await mount()

    await expect(chat.answer([{ indices: [] }])).resolves.toBe(false)
    expect(chat.sendRequest).not.toHaveBeenCalled()
  })

  it('cancels delayed keystrokes when the acknowledged input lease is lost', async () => {
    const chat = await mount()
    const { result } = await issue(() => chat.answer(SECOND_THEN_FIRST, TWO_QUESTIONS))
    expect(chat.sendRequest).toHaveBeenCalledTimes(1)

    await chat.hook.rerenderAsync({ enabled: false })
    await runAllTimers()

    await expect(result).resolves.toBe(false)
    expect(chat.sendRequest).toHaveBeenCalledTimes(1)
  })

  it('rejects an answer while another composed write holds the terminal', async () => {
    const chat = await mount()

    // An image paste sequence is mid-flight into the same PTY.
    expect(acquireMobileNativeChatTerminalWrite('terminal')).toBe(true)
    await expect(chat.pick(1)).resolves.toBe(false)
    expect(chat.sendRequest).not.toHaveBeenCalled()
    expect(chat.onSendError).toHaveBeenCalledWith('Answer not sent')

    releaseMobileNativeChatTerminalWrite('terminal')
    await expect(chat.pick(1)).resolves.toBe(true)
  })

  it('answers again on the same handle after an earlier answer already landed', async () => {
    const chat = await mount()

    await expect(chat.pick(0)).resolves.toBe(true)
    // A landed turn resolves false; left in its slot it would fence every later answer.
    await expect(chat.pick(1)).resolves.toBe(true)
    expect(chat.sendRequest).toHaveBeenCalledTimes(2)
    expect(chat.onSendError).not.toHaveBeenCalled()
  })

  it('fences a superseding answer after the cancelled chain moved the selector', async () => {
    const chat = await mount()
    const first = await issue(() =>
      chat.answer([{ indices: [0] }, { indices: [0] }], TWO_QUESTIONS)
    )
    // The first digit already advanced Claude to q2.
    const second = await issue(() => chat.pick(1))
    await runAllTimers()

    await expect(first.result).resolves.toBe(false)
    await expect(second.result).resolves.toBe(false)
    expect(chat.sendRequest).toHaveBeenCalledTimes(1)
    expectTerminalFree()
  })

  it('does not write a successor after the prior in-flight key is accepted', async () => {
    const chat = await mount()
    const sends = holdSends(chat.sendRequest)
    const first = await issue(() =>
      chat.answer([{ indices: [0] }, { indices: [0] }], TWO_QUESTIONS)
    )
    const second = await issue(() => chat.pick(1))

    // The successor is queued behind the in-flight key, not racing it.
    expect(chat.sendRequest).toHaveBeenCalledTimes(1)
    await settle(() => sends[0]!.resolve(ACCEPTED))
    await expect(first.result).resolves.toBe(false)
    await expect(second.result).resolves.toBe(false)
    expect(chat.sendRequest).toHaveBeenCalledTimes(1)
  })

  it.each([
    'does not write a successor after the prior delivery becomes ambiguous',
    'tells the user when a queued answer is fenced instead of dropping it silently'
  ])('%s', async () => {
    const chat = await mount()
    const sends = holdSends(chat.sendRequest)
    const first = await issue(() => chat.pick(0))
    const second = await issue(() => chat.pick(1))
    await settle(() => sends[0]!.reject(markRpcDeliveryUnknown(new Error('Connection closed'))))

    // The key may have landed; a blind successor could double-step the selector.
    await expect(first.result).resolves.toBe(false)
    await expect(second.result).resolves.toBe(false)
    expect(chat.sendRequest).toHaveBeenCalledTimes(1)
    // Only the newest answer owns the error surface; silence would look like a dead button.
    expect(chat.onSendError).toHaveBeenCalledTimes(1)
    expect(chat.onSendError).toHaveBeenCalledWith(UNVERIFIED_FENCE)
  })

  it('tells the user when a dropped lease fences a queued answer whose predecessor landed', async () => {
    const chat = await mount()
    const sends = holdSends(chat.sendRequest)
    const first = await issue(() => chat.pick(1))
    const second = await issue(() => chat.pick(0))
    // Unlike Stop and ask-cancel, a lost input lease writes no Escape, so the card stays up.
    await chat.hook.rerenderAsync({ enabled: false })
    await settle(() => sends[0]!.resolve(ACCEPTED))

    expect(chat.sendRequest).toHaveBeenCalledTimes(1)
    await expect(first.result).resolves.toBe(false)
    await expect(second.result).resolves.toBe(false)
    expect(chat.onSendError).toHaveBeenCalledTimes(1)
    expect(chat.onSendError).toHaveBeenCalledWith(UNVERIFIED_FENCE)
  })

  it.each([
    'lets a queued successor continue after the prior key is definitely rejected',
    'keeps the terminal locked while a queued successor writes'
  ])('%s', async () => {
    const chat = await mount()
    const sends = holdSends(chat.sendRequest)
    const first = await issue(() => chat.pick(0))
    const second = await issue(() => chat.pick(1))
    expect(chat.sendRequest).toHaveBeenCalledTimes(1)

    // Nothing landed, so the successor is cleared to write.
    await settle(() => sends[0]!.resolve(REJECTED))
    expect(chat.sendRequest).toHaveBeenCalledTimes(2)
    // The superseded chain unwinding behind it must not free the terminal.
    expect(acquireMobileNativeChatTerminalWrite('terminal')).toBe(false)

    await settle(() => sends[1]!.resolve(ACCEPTED))
    await expect(first.result).resolves.toBe(false)
    await expect(second.result).resolves.toBe(true)
    expect(chat.sendRequest).toHaveBeenCalledTimes(2)
    expectTerminalFree()
  })

  it.each<[string, AgentType]>([
    ['does not retire the fence banner when the superseded answer lands', 'claude'],
    ['does not retire the fence banner when a superseded pasted answer lands', 'grok']
  ])('%s', async (_name, agent) => {
    const chat = await mount(agent)
    const sends = holdSends(chat.sendRequest)
    const first = await issue(() => chat.pickAccepted(0))
    const second = await issue(() => chat.pickAccepted(1))
    await settle(() => sends[0]!.resolve(ACCEPTED))

    await expect(first.result).resolves.toBe(false)
    await expect(second.result).resolves.toBe(false)
    expect(chat.onSendError).toHaveBeenCalledWith(UNVERIFIED_FENCE)
    // The accepted hook runs after the fence and would clear the banner just raised.
    expect(chat.onAccepted).not.toHaveBeenCalled()
    expect(chat.sendRequest).toHaveBeenCalledTimes(1)
  })

  it.each<[string, AgentType]>([
    ['reports a landed answer that Stop cancelled with no successor waiting', 'claude'],
    ['reports a landed pasted answer that Stop cancelled with no successor', 'grok']
  ])('%s', async (_name, agent) => {
    const chat = await mount(agent)
    const sends = holdSends(chat.sendRequest)
    const first = await issue(() => chat.pickAccepted(1))
    // Stop, an ask cancel, and a dropped lease bump the generation with no successor.
    await settle(() => {
      chat.hook.current.cancelPending()
      sends[0]!.resolve(ACCEPTED)
    })

    // Calling a landed write a non-send invites a retry that double-steps or double-submits.
    await expect(first.result).resolves.toBe(true)
    expect(chat.onAccepted).toHaveBeenCalledTimes(1)
    expect(chat.onSendError).not.toHaveBeenCalled()
  })

  it('fences a third answer behind an already-fenced successor, reporting once', async () => {
    const chat = await mount()
    const sends = holdSends(chat.sendRequest)
    const first = await issue(() => chat.pick(0))
    const second = await issue(() => chat.pick(1))
    const third = await issue(() => chat.pick(0))
    expect(chat.sendRequest).toHaveBeenCalledTimes(1)

    await settle(() => sends[0]!.resolve(ACCEPTED))
    await expect(first.result).resolves.toBe(false)
    await expect(second.result).resolves.toBe(false)
    await expect(third.result).resolves.toBe(false)
    // The middle chain sent nothing, so only its inherited verdict can stop the third.
    expect(chat.sendRequest).toHaveBeenCalledTimes(1)
    expect(chat.onSendError).toHaveBeenCalledTimes(1)
    expect(chat.onSendError).toHaveBeenCalledWith(UNVERIFIED_FENCE)
  })

  it('queues a late third answer behind the successor already on the wire', async () => {
    const chat = await mount()
    const sends = holdSends(chat.sendRequest)
    const first = await issue(() => chat.pick(0))
    const second = await issue(() => chat.pick(1))
    await settle(() => sends[0]!.resolve(REJECTED))
    expect(chat.sendRequest).toHaveBeenCalledTimes(2)

    let third!: Promise<boolean>
    await act(async () => {
      third = chat.pick(0)
      await Promise.resolve()
      await Promise.resolve()
    })
    // The first chain's unwind must not have dropped the second's turn.
    expect(chat.sendRequest).toHaveBeenCalledTimes(2)

    await settle(() => sends[1]!.resolve(ACCEPTED))
    await expect(first.result).resolves.toBe(false)
    await expect(second.result).resolves.toBe(false)
    await expect(third).resolves.toBe(false)
    expect(chat.sendRequest).toHaveBeenCalledTimes(2)
  })
})
