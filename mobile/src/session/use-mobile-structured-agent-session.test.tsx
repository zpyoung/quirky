import { act } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../../src/shared/agent-session-journal-types'
import type { AgentSessionSubscribeEvent } from '../../../src/shared/agent-session-wire'
import type { SessionOptionDescriptor } from '../../../src/shared/native-chat-session-options'
import { needsYouItemView } from '../../../src/shared/needs-you/needs-you-types'
import { NEEDS_YOU_CHAT_PROMPTS_CAPABILITY } from '../../../src/shared/avatar/avatar-capability'
import { rpcOk } from '../test-support/rpc-test-client'
import { markRpcDeliveryUnknown } from '../transport/rpc-delivery-ambiguity'
import { formatQuestionFreeTextAnswer } from './mobile-native-chat-question'
import { structuredAgentSessionHostSupport } from './mobile-structured-agent-session-host-support'
import {
  journalSnapshot,
  sendResult,
  structuredSessionHost
} from './mobile-structured-session.test-fixture'
import { fieldsOf, mutationOk } from './use-mobile-structured-agent-session-queued.test-fixture'

function listedModelIds(snapshot: readonly SessionOptionDescriptor[]): string[] {
  const model = snapshot.find((descriptor) => descriptor.id === 'model')
  return model?.kind.type === 'select' ? model.kind.choices.map((choice) => choice.value) : []
}

function messageSnapshot() {
  return journalSnapshot(
    [
      {
        itemId: 'msg-1',
        revision: 1,
        sequence: 1,
        observedAt: 10,
        body: {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: 'sent before the blip' }]
        }
      }
    ],
    1
  )
}

const PENDING = {
  state: 'pending',
  selectedOptionId: null,
  resolvedBy: null,
  resolvedAt: null
} as const

function approvalItem(itemId = 'approval-1', revision = 2): AgentJournalRenderItem {
  return {
    itemId,
    revision,
    sequence: 1,
    observedAt: 10,
    body: {
      kind: 'approval',
      title: 'Allow Bash?',
      detail: 'rm -rf build',
      options: [
        { id: 'allow-once', label: 'Allow once', intent: 'allow_once' },
        { id: 'deny', label: 'Deny', intent: 'reject_once' }
      ],
      resolution: PENDING
    }
  }
}

function questionItem(itemId = 'question-1', revision = 7): AgentJournalRenderItem {
  return {
    itemId,
    revision,
    sequence: 2,
    observedAt: 12,
    body: {
      kind: 'question',
      question: 'Pick destination',
      freeTextQuestionId: 'free-q',
      options: [
        { id: 'choice-a', label: 'Choice A' },
        { id: 'choice-b', label: 'Choice B' }
      ],
      resolution: PENDING
    }
  }
}

const EFFORTS = [
  { value: 'low', label: 'Low' },
  { value: 'high', label: 'High' }
]

function resolvedPrompt(params: unknown) {
  return mutationOk({
    itemId: String(fieldsOf(params).itemId ?? ''),
    revision: 2,
    resolution: {
      state: 'resolved',
      selectedOptionId: String(fieldsOf(params).optionId ?? ''),
      resolvedBy: 'mobile',
      resolvedAt: 123
    }
  })
}

const HOST_REPLIES = {
  'agentSession.send': sendResult('accepted'),
  'agentSession.options': rpcOk({
    models: [
      {
        id: 'gpt-fast',
        label: 'GPT Fast',
        isDefault: true,
        defaultEffort: 'low',
        efforts: EFFORTS
      },
      {
        id: 'gpt-slow',
        label: 'GPT Slow',
        isDefault: false,
        defaultEffort: 'high',
        efforts: EFFORTS
      }
    ],
    current: { model: 'gpt-fast', effort: 'low' }
  }),
  'agentSession.setOption': mutationOk({
    key: 'model',
    value: 'gpt-fast',
    options: { model: 'gpt-fast' }
  }),
  'agentSession.respondToApproval': resolvedPrompt,
  'agentSession.respondToQuestion': resolvedPrompt
}

function deliveryUnknown(): never {
  throw markRpcDeliveryUnknown(new Error('Connection closed'))
}

const sessionHost = () => structuredSessionHost(HOST_REPLIES)

const OPERATION_ID = /^\d{13}-[0-9a-f]{32}$/
const ENVELOPE = { sessionId: 'session-1', expectedRuntimeFence: 3 }
const MUTATION_ENVELOPE = {
  ...ENVELOPE,
  clientOperationId: expect.any(String),
  payloadFingerprint: expect.any(String)
}

describe('useMobileStructuredAgentSession', () => {
  it('uses the selected host and displayed prompt revision for a capable host', async () => {
    const host = sessionHost()
    const hook = await host.mount(
      { hostSupport: structuredAgentSessionHostSupport([NEEDS_YOU_CHAT_PROMPTS_CAPABILITY]) },
      journalSnapshot([approvalItem()])
    )
    host.reply({
      'needsYou.answer': rpcOk({
        item: needsYouItemView({
          id: 'settled',
          kind: 'chat-prompt',
          source: { kind: 'chat-approval', id: 'session-1' },
          originalText: 'Allow Bash?',
          floor: null,
          blocked: true,
          informational: false,
          holdKey: 'chat:session-1:approval-1',
          directNotice: null,
          hostId: 'local',
          remoteItemId: null,
          summary: null,
          deadlineAt: 0,
          state: 'resolved',
          batchId: null,
          settledBy: null,
          createdAt: 0,
          updatedAt: 1
        })
      })
    })
    await act(async () => {
      expect(await hook.current.respondPermission(hook.current.permission!.options[0]!.send)).toBe(
        true
      )
    })
    expect(host.sendRequest).toHaveBeenCalledWith('needsYou.answer', {
      chatPrompt: { sessionId: 'session-1', promptId: 'approval-1', epoch: 'epoch-1', revision: 2 },
      optionId: 'allow-once',
      surface: 'phone'
    })
    expect(host.calls('agentSession.respondToApproval')).toHaveLength(0)
  })

  it('shows a live suggestion only for its completed turn in the current journal', async () => {
    const host = sessionHost()
    const hook = await host.mount()
    const snapshot = journalSnapshot()
    const latestTurn = {
      itemId: 'ended-turn',
      observedAt: 1,
      turn: { turnId: 'turn-1', state: 'completed', outcome: 'success' }
    } as const
    host.emit({ ...snapshot, page: { ...snapshot.page, latestTurn, working: false } })
    const offer = {
      type: 'batch',
      sessionId: 'session-1',
      fence: 3,
      batch: {
        cursor: { epoch: 'epoch-1', sequence: 0 },
        items: [],
        removedItemIds: [],
        submissions: []
      },
      promptSuggestion: { turnItemId: latestTurn.itemId, text: 'Try another regression case' }
    } satisfies AgentSessionSubscribeEvent
    host.emit({ ...offer, fence: 2 })
    expect(hook.current.promptSuggestion).toBeUndefined()
    host.emit(offer)
    expect(hook.current.promptSuggestion).toEqual(offer.promptSuggestion)
    host.emit({ ...offer, promptSuggestion: null })
    expect(hook.current.promptSuggestion).toBeUndefined()
  })

  it('subscribes and holds structured sessions without nativeChat or terminal RPCs', async () => {
    const host = sessionHost()
    await host.mount()

    await vi.waitFor(() =>
      expect(host.subscribe).toHaveBeenCalledWith(
        'agentSession.subscribe',
        { sessionId: 'session-1' },
        expect.any(Function)
      )
    )
    await vi.waitFor(() =>
      expect(host.sendRequest).toHaveBeenCalledWith(
        'agentSession.hold',
        expect.objectContaining({ sessionId: 'session-1', holderId: expect.any(String) }),
        expect.any(Object)
      )
    )
    expect(host.sendRequest).not.toHaveBeenCalledWith(
      expect.stringMatching(/^(nativeChat|terminal)\./),
      expect.anything(),
      expect.anything()
    )
  })

  it('re-holds after a reconnect that outlives the host release grace', async () => {
    const host = sessionHost()
    const hook = await host.mount()
    await vi.waitFor(() => expect(host.calls('agentSession.hold')).toHaveLength(1))
    await vi.waitFor(() => expect(host.subscribe).toHaveBeenCalledTimes(1))

    // The host may evict the provider child after its grace, so reconnect acquires before replaying.
    await hook.update({ connected: false })
    expect(host.unsubscribe).toHaveBeenCalledTimes(1)
    await hook.update({ connected: true })

    await vi.waitFor(() => expect(host.calls('agentSession.hold')).toHaveLength(2))
    await vi.waitFor(() => expect(host.subscribe).toHaveBeenCalledTimes(2))
    const holdOrders = host.sendRequest.mock.invocationCallOrder.filter(
      (_, index) => host.sendRequest.mock.calls[index]?.[0] === 'agentSession.hold'
    )
    expect(holdOrders[1]).toBeLessThan(host.subscribe.mock.invocationCallOrder[1]!)
  })

  it('sends with the shared structured mutation envelope after the stream fence lands', async () => {
    const host = sessionHost()
    const hook = await host.mount({}, journalSnapshot())

    await act(async () => {
      expect(await hook.current.sendWithOutcome('hello')).toBe('accepted')
    })

    expect(host.sendRequest).toHaveBeenCalledWith(
      'agentSession.send',
      expect.objectContaining({
        envelope: expect.objectContaining({
          ...MUTATION_ENVELOPE,
          clientOperationId: expect.stringMatching(OPERATION_ID)
        }),
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hello' }] }
      }),
      expect.any(Object)
    )
  })

  it('surfaces structured prompt cards and option snapshots', async () => {
    const host = sessionHost()
    const hook = await host.mount({}, journalSnapshot())
    host.emit(journalSnapshot())
    host.emit(journalSnapshot([approvalItem(), questionItem()]))

    await vi.waitFor(() => expect(hook.current.permission).not.toBeNull())
    await vi.waitFor(() => expect(hook.current.question).not.toBeNull())
    // The seed paints first; the session's own list is what a pick is checked against.
    await vi.waitFor(() =>
      expect(listedModelIds(hook.current.optionSnapshot)).toContain('gpt-slow')
    )

    expect(hook.current.permission).toMatchObject({
      title: 'Allow Bash?',
      detail: 'rm -rf build',
      options: [
        { label: 'Allow once', send: expect.any(String) },
        { label: 'Deny', send: expect.any(String) }
      ]
    })
    expect(hook.current.question).toMatchObject({
      question: 'Pick destination',
      allowOther: true,
      optionTokens: [expect.any(String), expect.any(String)],
      freeTextToken: expect.any(String)
    })
    expect(hook.current.optionSurface.getSnapshot()).toEqual(hook.current.optionSnapshot)

    await act(async () => {
      expect(await hook.current.setStructuredOption('model', 'gpt-fast')).toBe(true)
    })
    expect(host.sendRequest).toHaveBeenCalledWith(
      'agentSession.setOption',
      expect.objectContaining({
        envelope: expect.objectContaining(MUTATION_ENVELOPE),
        key: 'model',
        value: 'gpt-fast'
      }),
      expect.any(Object)
    )
    expect(host.sendRequest).toHaveBeenCalledWith('settings.mutateNativeChatSessionOptions', {
      type: 'apply-picks',
      agent: 'codex',
      picks: [{ modelId: 'gpt-fast', optionId: 'model', value: 'gpt-fast' }]
    })

    await act(async () => {
      expect(await hook.current.respondPermission(hook.current.permission!.options[0]!.send)).toBe(
        true
      )
    })
    expect(host.sendRequest).toHaveBeenCalledWith(
      'agentSession.respondToApproval',
      expect.objectContaining({
        envelope: expect.objectContaining(ENVELOPE),
        itemId: 'approval-1',
        optionId: 'allow-once'
      }),
      expect.any(Object)
    )

    await act(async () => {
      expect(
        await hook.current.respondQuestion(
          formatQuestionFreeTextAnswer(hook.current.question!, 'custom answer')
        )
      ).toBe(true)
    })
    expect(host.sendRequest).toHaveBeenCalledWith(
      'agentSession.respondToQuestion',
      expect.objectContaining({
        envelope: expect.objectContaining(ENVELOPE),
        itemId: 'question-1',
        optionId: `${encodeURIComponent('free-q')}:${encodeURIComponent('custom answer')}`
      }),
      expect.any(Object)
    )
  })

  it('sends structured image attachments in the message body', async () => {
    const host = sessionHost()
    const hook = await host.mount({}, journalSnapshot())

    await act(async () => {
      expect(
        await hook.current.sendWithOutcome('look at this', undefined, undefined, [
          { path: '/tmp/a.png', previewUri: 'file:///a.jpg' }
        ])
      ).toBe('accepted')
    })

    expect(host.sendRequest).toHaveBeenCalledWith(
      'agentSession.send',
      expect.objectContaining({
        envelope: expect.objectContaining(MUTATION_ENVELOPE),
        body: {
          kind: 'message',
          role: 'user',
          blocks: [
            { type: 'text', text: 'look at this' },
            { type: 'image-ref', path: '/tmp/a.png' }
          ]
        }
      }),
      expect.any(Object)
    )
  })

  it('rejects preview-only structured image URIs instead of sending them as host paths', async () => {
    const host = sessionHost()
    const hook = await host.mount({}, journalSnapshot())
    host.sendRequest.mockClear()

    await act(async () => {
      expect(await hook.current.sendWithOutcome('look at this', ['file:///a.jpg'])).toBe('rejected')
    })

    expect(host.onSendError).toHaveBeenCalledWith('Message not sent')
    expect(host.sendRequest).not.toHaveBeenCalledWith(
      'agentSession.send',
      expect.objectContaining({
        body: expect.objectContaining({
          blocks: expect.arrayContaining([{ type: 'image-ref', path: 'file:///a.jpg' }])
        })
      }),
      expect.any(Object)
    )
  })

  it('answers the prompt captured by a structured card after a newer prompt lands', async () => {
    const host = sessionHost()
    const hook = await host.mount(
      {},
      journalSnapshot([approvalItem('approval-old', 4), questionItem('question-old', 8)])
    )
    const approvalToken = hook.current.permission!.options[0]!.send
    const questionToken = hook.current.question!.optionTokens[0]!
    const freeText = formatQuestionFreeTextAnswer(hook.current.question!, 'old answer')

    host.emit(journalSnapshot([approvalItem('approval-new', 9), questionItem('question-new', 10)]))
    host.sendRequest.mockClear()

    await act(async () => {
      expect(await hook.current.respondPermission(approvalToken)).toBe(true)
      expect(await hook.current.respondQuestion(questionToken)).toBe(true)
      expect(await hook.current.respondQuestion(freeText)).toBe(true)
    })

    expect(host.sendRequest).toHaveBeenCalledWith(
      'agentSession.respondToApproval',
      expect.objectContaining({
        itemId: 'approval-old',
        expectedRevision: 4,
        optionId: 'allow-once'
      }),
      expect.any(Object)
    )
    for (const optionId of [
      'choice-a',
      `${encodeURIComponent('free-q')}:${encodeURIComponent('old answer')}`
    ]) {
      expect(host.sendRequest).toHaveBeenCalledWith(
        'agentSession.respondToQuestion',
        expect.objectContaining({ itemId: 'question-old', expectedRevision: 8, optionId }),
        expect.any(Object)
      )
    }
  })

  it('surfaces unknown structured prompt responses as unconfirmed', async () => {
    const host = sessionHost()
    const hook = await host.mount({}, journalSnapshot([approvalItem(), questionItem()]))
    host.reply({ 'agentSession.respondToApproval': deliveryUnknown })
    host.onSendError.mockClear()

    await act(async () => {
      expect(await hook.current.respondPermission(hook.current.permission!.options[0]!.send)).toBe(
        false
      )
    })
    expect(host.onSendError).toHaveBeenCalledWith(
      'Response unconfirmed — check chat before retrying'
    )

    host.reply({ 'agentSession.respondToQuestion': deliveryUnknown })
    host.onSendError.mockClear()

    await act(async () => {
      expect(await hook.current.respondQuestion(hook.current.question!.optionTokens[0]!)).toBe(
        false
      )
    })
    expect(host.onSendError).toHaveBeenCalledWith('Answer unconfirmed — check chat before retrying')
  })

  it('uses a fresh operation id when a prompt response delivery is unknown', async () => {
    const host = sessionHost()
    const hook = await host.mount({}, journalSnapshot([approvalItem()]))
    let attempts = 0
    host.reply({
      'agentSession.respondToApproval': (params) =>
        attempts++ === 0 ? deliveryUnknown() : resolvedPrompt(params)
    })

    const token = hook.current.permission!.options[0]!.send
    await act(async () => {
      expect(await hook.current.respondPermission(token)).toBe(false)
      expect(await hook.current.respondPermission(token)).toBe(true)
    })

    const [firstId, retryId, ...rest] = host.operationIds('agentSession.respondToApproval')
    expect(rest).toEqual([])
    expect(firstId).toMatch(OPERATION_ID)
    expect(retryId).toMatch(OPERATION_ID)
    expect(retryId).not.toBe(firstId)
  })

  it('keeps structured option changes dispatched after unknown delivery', async () => {
    const host = sessionHost()
    const hook = await host.mount({}, journalSnapshot())
    await vi.waitFor(() =>
      expect(listedModelIds(hook.current.optionSnapshot)).toContain('gpt-slow')
    )
    host.reply({ 'agentSession.setOption': deliveryUnknown })
    host.onSendError.mockClear()

    await act(async () => {
      expect(await hook.current.setStructuredOption('model', 'gpt-slow')).toBe(true)
    })

    expect(
      hook.current.optionSnapshot.find((descriptor) => descriptor.id === 'model')
    ).toMatchObject({
      valueSource: 'dispatched',
      kind: expect.objectContaining({ currentValue: 'gpt-slow' })
    })
    expect(host.onSendError).not.toHaveBeenCalled()
  })

  it('reports structured Stop as unconfirmed after unknown delivery', async () => {
    const host = sessionHost()
    const hook = await host.mount(
      {},
      journalSnapshot([
        {
          itemId: 'status-1',
          revision: 1,
          sequence: 3,
          observedAt: 14,
          body: {
            kind: 'status',
            text: 'Working',
            turnLifecycle: { turnId: 'turn-1', state: 'running' }
          }
        }
      ])
    )
    host.reply({ 'agentSession.cancel': deliveryUnknown })
    host.onSendError.mockClear()

    await act(async () => {
      hook.current.cancel()
      await Promise.resolve()
    })

    expect(host.onSendError).toHaveBeenCalledWith('Stop unconfirmed — check chat before retrying')
  })

  it('releases a landed hold when the structured tab unmounts', async () => {
    const host = sessionHost()
    const hook = await host.mount()
    await vi.waitFor(() =>
      expect(host.sendRequest).toHaveBeenCalledWith(
        'agentSession.hold',
        expect.objectContaining({ sessionId: 'session-1' }),
        expect.any(Object)
      )
    )
    const { holderId } = host.request('agentSession.hold').params

    hook.unmount()

    await vi.waitFor(() =>
      expect(host.sendRequest).toHaveBeenCalledWith(
        'agentSession.release',
        { sessionId: 'session-1', holderId },
        expect.any(Object)
      )
    )
  })

  it('keeps the transcript visible while reconnecting', async () => {
    const host = sessionHost()
    const hook = await host.mount({}, messageSnapshot())
    expect(hook.current.session.messages).toHaveLength(1)

    await hook.update({ connected: false })
    expect(hook.current.session.messages).toHaveLength(1)
    expect(hook.current.session.status).toBe('ready')

    await hook.update({ connected: true })
    expect(hook.current.session.messages).toHaveLength(1)
  })

  it('restores the correct cached transcript when switching tabs offline', async () => {
    const host = sessionHost()
    const hook = await host.mount({}, messageSnapshot())
    expect(hook.current.session.messages).toHaveLength(1)

    await hook.update({ connected: false, sessionId: 'session-2' })
    expect(hook.current.session.messages).toEqual([])
    expect(hook.current.session.status).toBe('idle')

    await hook.update({ connected: false, sessionId: 'session-1' })
    expect(hook.current.session.messages).toHaveLength(1)
  })

  it('isolates matching provider session ids across host and workspace sources', async () => {
    const host = sessionHost()
    const hook = await host.mount({}, messageSnapshot())
    expect(hook.current.session.messages).toHaveLength(1)

    await hook.update({ connected: false, sourceIdentity: 'host-b\0workspace-b' })
    expect(hook.current.session.messages).toEqual([])
  })
})
