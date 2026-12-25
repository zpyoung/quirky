// Stop never touches the queue: cards stay on the host under a queue-level pause. Older hosts
// retain the copy-before-delete Edit fallback.

import AsyncStorage from '@react-native-async-storage/async-storage'
import { act } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { structuredAgentSessionPayloadFingerprint } from '../../../src/shared/structured-agent-session-mutation'
import type { AgentSessionSubscribeEvent } from '../../../src/shared/agent-session-wire'
import { agentSessionVisibleFailureFacts } from '../../../src/shared/agent-session-visible-failures'
import type * as AgentSessionVisibleFailures from '../../../src/shared/agent-session-visible-failures'
import { rpcFail, rpcOk } from '../test-support/rpc-test-client'
import { markRpcDeliveryUnknown } from '../transport/rpc-delivery-ambiguity'
import type { RpcResponse } from '../transport/types'
import type { StructuredAgentSessionHostSupport } from './mobile-structured-agent-session-host-support'
import { structuredSessionHost } from './mobile-structured-session.test-fixture'
import {
  CAPABLE,
  LEGACY,
  SESSION_ID,
  acceptedSubmission,
  batchEvent,
  fieldsOf,
  mutationOk,
  queuedDraft,
  snapshotEvent
} from './use-mobile-structured-agent-session-queued.test-fixture'

vi.mock('../../../src/shared/agent-session-visible-failures', async (importOriginal) => {
  const original = await importOriginal<typeof AgentSessionVisibleFailures>()
  return {
    ...original,
    agentSessionVisibleFailureFacts: vi.fn(original.agentSessionVisibleFailureFacts)
  }
})

const SEND = 'agentSession.send'
const CANCEL = 'agentSession.cancel'
const QUEUED_SEND = 'agentSession.queuedMessageSend'
const QUEUED_DELETE = 'agentSession.queuedMessageDelete'
const RESUME = 'agentSession.queuedMessagesResume'
const DRAFT = queuedDraft({ messageId: 'draft-1' })
const CONTROLLING = { ...CAPABLE, phoneConversationControl: true }

describe('mobile structured queued messages', () => {
  let host: ReturnType<typeof structuredSessionHost>
  const appendText = vi.fn((_text: string) => true)

  async function mountSession(
    hostSupport: StructuredAgentSessionHostSupport,
    event: AgentSessionSubscribeEvent = snapshotEvent()
  ) {
    return host.mount({ agent: 'claude', hostSupport, appendComposerText: appendText }, event)
  }

  /** Global invocation order of the first `method` request, for cross-spy ordering. */
  function callOrderOf(method: string): number | undefined {
    return host.sendRequest.mock.invocationCallOrder.find(
      (_, index) => host.sendRequest.mock.calls[index]?.[0] === method
    )
  }

  /** A first send whose acknowledgement is lost, then `answer` under the second send's own id. */
  function loseFirstAck(answer: (id: string) => RpcResponse) {
    let attempts = 0
    host.reply({
      [SEND]: (params) => {
        if (++attempts === 1) {
          throw markRpcDeliveryUnknown(new Error('Connection closed'))
        }
        return answer(String(fieldsOf(fieldsOf(params).envelope).clientOperationId))
      }
    })
  }

  beforeEach(() => {
    vi.clearAllMocks()
    host = structuredSessionHost()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  describe('capability-gated delivery', () => {
    it('scans failure facts only when a returned card needs them', async () => {
      const hook = await mountSession(CAPABLE)
      host.emit(snapshotEvent({ runningTurn: true }))
      expect(agentSessionVisibleFailureFacts).not.toHaveBeenCalled()
      host.emit(
        snapshotEvent({
          queuedMessages: [
            queuedDraft({
              messageId: 'returned',
              state: 'returned',
              returnedRejection: { kind: 'notSignedIn' }
            })
          ]
        })
      )
      expect(agentSessionVisibleFailureFacts).toHaveBeenCalledTimes(1)
      expect(hook.current.queued.cards[0]?.caption).toContain('claude auth login')
    })

    it('sends delivery: queue-if-active — fingerprint included — only on a capable host', async () => {
      host.reply({
        [SEND]: mutationOk({
          clientMessageId: 'client-1',
          queued: { messageId: 'client-1', position: 1, state: 'waiting' }
        })
      })
      const hook = await mountSession(CAPABLE)
      await act(async () => {
        expect(await hook.current.sendWithOutcome('queue me')).toBe('queued')
      })
      const { params, envelope } = host.request(SEND)
      expect(params.delivery).toBe('queue-if-active')
      expect(envelope.payloadFingerprint).toBe(
        structuredAgentSessionPayloadFingerprint({
          method: SEND,
          sessionId: SESSION_ID,
          fields: { body: params.body, delivery: 'queue-if-active' }
        })
      )
      expect(AsyncStorage.setItem).not.toHaveBeenCalled()
    })

    it.each([
      { preference: false, delivery: undefined },
      { preference: true, delivery: 'queue-if-active' }
    ])(
      'takes the current desktop preference ($preference) on a tap',
      async ({ preference, delivery }) => {
        host.reply({
          'settings.get': rpcOk({ settings: { nativeChatQueueFollowUps: preference } }),
          [SEND]: mutationOk({ clientMessageId: 'client-1' })
        })
        const hook = await mountSession(CONTROLLING, snapshotEvent({ runningTurn: true }))
        await act(async () => {
          await hook.current.sendWithOutcome('follow up')
        })
        expect(host.request(SEND).params.delivery).toBe(delivery)
      }
    )

    it.each([
      { intent: 'queue', delivery: 'queue-if-active' },
      { intent: 'steer', delivery: undefined }
    ] as const)(
      'uses a held Send choice ($intent) for this message only',
      async ({ intent, delivery }) => {
        host.reply({ [SEND]: mutationOk({ clientMessageId: 'client-1' }) })
        const hook = await mountSession(CONTROLLING, snapshotEvent({ runningTurn: true }))
        await act(async () => {
          await hook.current.sendWithOutcome(
            'chosen follow-up',
            undefined,
            undefined,
            undefined,
            intent
          )
        })
        expect(host.request(SEND).params.delivery).toBe(delivery)
        expect(host.calls('settings.get')).toHaveLength(0)
      }
    )

    it('keeps today’s request exactly against an incapable host', async () => {
      host.reply({
        [SEND]: mutationOk({
          clientMessageId: 'client-1',
          submission: {
            ...acceptedSubmission('client-1'),
            providerItemId: null,
            resolvedAt: 10
          }
        })
      })
      const hook = await mountSession(LEGACY)
      await act(async () => {
        expect(await hook.current.sendWithOutcome('plain send')).toBe('accepted')
      })
      const { params, envelope } = host.request(SEND)
      expect('delivery' in params).toBe(false)
      expect(envelope.payloadFingerprint).toBe(
        structuredAgentSessionPayloadFingerprint({
          method: SEND,
          sessionId: SESSION_ID,
          fields: { body: params.body }
        })
      )
    })

    it('a new send follows the current host capability after acknowledgement loss', async () => {
      loseFirstAck((id) => mutationOk({ clientMessageId: id, submission: acceptedSubmission(id) }))
      const capable = await mountSession(CAPABLE)
      await act(async () => {
        expect(await capable.current.sendWithOutcome('again')).toBe('unknown')
      })
      capable.unmount()
      const legacy = await mountSession(LEGACY)
      await act(async () => {
        expect(await legacy.current.sendWithOutcome('again')).toBe('accepted')
      })
      const first = host.request(SEND, 0)
      const second = host.request(SEND, 1)
      expect(first.params.delivery).toBe('queue-if-active')
      expect('delivery' in second.params).toBe(false)
      expect(second.envelope.clientOperationId).not.toBe(first.envelope.clientOperationId)
    })
  })

  it('keeps a next-message agent through a refused send, then uses it for one queued message', async () => {
    let attempts = 0
    host.reply({
      [SEND]: (params) => {
        if (++attempts === 1) {
          return rpcOk({
            ok: false,
            refusal: { code: 'agent_session_operation_invalid', message: 'Not taken.' }
          })
        }
        const id = String(fieldsOf(fieldsOf(params).envelope).clientOperationId)
        return mutationOk({
          clientMessageId: id,
          queued: { messageId: id, position: 1, state: 'waiting' }
        })
      }
    })
    const hook = await mountSession(
      { ...CAPABLE, queuedAgent: true },
      snapshotEvent({ runningTurn: true })
    )
    act(() => hook.current.pickMessageAgent('codex'))
    for (const outcome of ['rejected', 'queued', 'queued']) {
      await act(async () => {
        expect(await hook.current.sendWithOutcome('for the next agent')).toBe(outcome)
      })
    }
    expect([0, 1, 2].map((index) => host.request(SEND, index).params.queuedAgent)).toEqual([
      'codex',
      'codex',
      undefined
    ])
    expect(hook.current.messageAgent).toBeNull()
  })

  it('an ack-lost queued send never absorbs the next identical message', async () => {
    loseFirstAck((id) =>
      mutationOk({ clientMessageId: id, queued: { messageId: id, position: 1, state: 'waiting' } })
    )
    const hook = await mountSession(CAPABLE, snapshotEvent({ runningTurn: true }))
    await act(async () => {
      expect(await hook.current.sendWithOutcome('held')).toBe('unknown')
    })
    const firstId = String(host.request(SEND).envelope.clientOperationId)
    host.emit(batchEvent([queuedDraft({ messageId: firstId })]))
    await act(async () => {
      expect(await hook.current.sendWithOutcome('held')).toBe('queued')
    })
    expect(host.calls(SEND)).toHaveLength(2)
    expect(host.request(SEND, 1).envelope.clientOperationId).not.toBe(firstId)
  })

  describe('cards from the published list', () => {
    it('renders published drafts as cards and follows later frames', async () => {
      const hook = await mountSession(CAPABLE, snapshotEvent({ queuedMessages: [DRAFT] }))
      expect(hook.current.queued.cards).toEqual([
        {
          messageId: 'draft-1',
          text: 'text of draft-1',
          state: 'waiting',
          paused: false,
          needsAttention: false,
          caption: null,
          attribution: null
        }
      ])
      // A frame without the field leaves the list alone; null empties it.
      host.emit(batchEvent())
      expect(hook.current.queued.cards).toHaveLength(1)
      host.emit(batchEvent(null))
      expect(hook.current.queued.cards).toEqual([])
    })

    it.each([
      {
        title:
          'hides a waiting card once a submission names it as its hand-off, as the desktop does',
        drafts: ['drained', 'still-waiting'],
        submission: acceptedSubmission('fresh-hand-off-id', 'drained'),
        shown: ['still-waiting']
      },
      {
        title: 'never hides a card by a direct send that merely shares its id',
        drafts: ['same-id'],
        submission: acceptedSubmission('same-id'),
        shown: ['same-id']
      }
    ])('$title', async ({ drafts, submission, shown }) => {
      const hook = await mountSession(
        CAPABLE,
        snapshotEvent({
          queuedMessages: drafts.map((messageId) => queuedDraft({ messageId })),
          submissions: [submission]
        })
      )
      expect(hook.current.queued.cards.map((card) => card.messageId)).toEqual(shown)
    })

    // A host keeps an accepted, never-sent message across a restart; only queueing is gated.
    it('shows the cards a host that does not queue sends publishes', async () => {
      const hook = await mountSession(LEGACY)
      host.emit(
        batchEvent(
          [queuedDraft({ messageId: 'kept-1' }), queuedDraft({ messageId: 'behind', position: 2 })],
          [],
          null
        )
      )
      expect(
        hook.current.queued.cards.map(({ messageId, caption }) => ({ messageId, caption }))
      ).toEqual([
        { messageId: 'kept-1', caption: null },
        { messageId: 'behind', caption: null }
      ])
      expect(hook.current.queued.pause).toBeNull()
    })
  })

  describe('card actions', () => {
    const cardIds = (hook: Awaited<ReturnType<typeof mountSession>>) =>
      hook.current.queued.cards.map((card) => card.messageId)
    const legacyWithDraft = () => mountSession(LEGACY, snapshotEvent({ queuedMessages: [DRAFT] }))
    const dispatched = () =>
      mutationOk({ deleted: false, messageId: 'draft-1', disposition: 'dispatched' })

    it('Send-now consumes through agentSession.queuedMessageSend', async () => {
      host.reply({
        [QUEUED_SEND]: mutationOk({
          clientMessageId: 'draft-1',
          // Every hand-off goes out under a fresh id and names its draft.
          submission: {
            ...acceptedSubmission('hand-off-1', 'draft-1'),
            dispatchState: 'pending',
            providerItemId: null,
            resolvedAt: null
          }
        })
      })
      const hook = await mountSession(CAPABLE)
      await act(async () => {
        expect(await hook.current.queued.send('draft-1')).toBe(true)
      })
      expect(host.request(QUEUED_SEND).params.messageId).toBe('draft-1')
    })

    it('each press of a card action carries its own id, even while an earlier press is unanswered', async () => {
      const held = Promise.withResolvers<RpcResponse>()
      host.reply({ [QUEUED_SEND]: () => held.promise, [QUEUED_DELETE]: () => held.promise })
      const hook = await mountSession(CAPABLE)
      const presses: Promise<boolean>[] = []
      act(() => {
        const { queued } = hook.current
        presses.push(queued.send('draft-1'), queued.send('draft-1'))
        presses.push(queued.delete('draft-1'), queued.delete('draft-1'))
      })
      await act(async () => {
        held.resolve(rpcOk({}))
        await Promise.all(presses)
      })
      for (const method of [QUEUED_SEND, QUEUED_DELETE]) {
        expect(host.request(method, 1).envelope.clientOperationId).not.toBe(
          host.request(method, 0).envelope.clientOperationId
        )
      }
    })

    it('Delete reads the union result: a dispatched draft was already sent', async () => {
      host.reply({ [QUEUED_DELETE]: dispatched() })
      const hook = await mountSession(CAPABLE)
      await act(async () => {
        expect(await hook.current.queued.delete('draft-1')).toBe(false)
      })
      expect(host.onSendError).toHaveBeenCalledWith('This message was already sent.')
    })

    it('Clear all deletes every shown card on the existing host contract', async () => {
      const ids = ['draft-1', 'draft-2']
      host.reply({
        [QUEUED_DELETE]: (params) =>
          fieldsOf(params).messageId === 'draft-1'
            ? mutationOk({ deleted: true, messageId: 'draft-1' })
            : mutationOk({ deleted: false, messageId: 'draft-2', disposition: 'missing' })
      })
      const hook = await mountSession(
        LEGACY,
        snapshotEvent({ queuedMessages: ids.map((messageId) => queuedDraft({ messageId })) })
      )
      expect(hook.current.queued.clear).toBeDefined()
      await act(async () => expect(await hook.current.queued.clear(ids)).toBe(true))
      expect(host.calls(QUEUED_DELETE)).toHaveLength(2)
      expect(host.request(QUEUED_DELETE, 1).params.messageId).toBe('draft-2')
    })

    it('Edit copies the card’s shown text into the composer before its delete leaves', async () => {
      host.reply({ [QUEUED_DELETE]: mutationOk({ deleted: true, messageId: 'draft-1' }) })
      const hook = await legacyWithDraft()
      await act(async () => {
        expect(await hook.current.queued.edit!('draft-1')).toBe(true)
      })
      // The copy comes from the card the user is looking at, not from any answer.
      expect(appendText.mock.calls).toEqual([['text of draft-1']])
      // Copy-first, so no Delete outcome can lose the text.
      expect(appendText.mock.invocationCallOrder[0]).toBeLessThan(callOrderOf(QUEUED_DELETE)!)
      // A plain delete: only the message id goes out, and nothing durable is written.
      expect(host.request(QUEUED_DELETE).params.messageId).toBe('draft-1')
      expect(AsyncStorage.setItem).not.toHaveBeenCalled()
    })

    it('Edit keeps the copied text when the delete fails; the card stays beside it', async () => {
      host.reply({ [QUEUED_DELETE]: rpcFail('boom', 'runtime_error') })
      const hook = await legacyWithDraft()
      await act(async () => {
        expect(await hook.current.queued.edit!('draft-1')).toBe(false)
      })
      expect(appendText.mock.calls).toEqual([['text of draft-1']])
      expect(cardIds(hook)).toEqual(['draft-1'])
    })

    it('Edit racing the drain still copies; the user hears it already went out', async () => {
      host.reply({ [QUEUED_DELETE]: dispatched() })
      const hook = await legacyWithDraft()
      await act(async () => {
        expect(await hook.current.queued.edit!('draft-1')).toBe(false)
      })
      expect(appendText.mock.calls).toEqual([['text of draft-1']])
      // The copy is still in the composer: say so, or it reads as unsent and goes out twice.
      expect(host.onSendError).toHaveBeenCalledWith(
        'Already sent — your text is still in the composer.'
      )
    })

    it('Edit that copied nothing deletes nothing and does not report a copy', async () => {
      const hook = await legacyWithDraft()
      appendText.mockReturnValueOnce(false)
      const onCopied = vi.fn()
      await act(async () => {
        expect(await hook.current.queued.edit!('draft-1', onCopied)).toBe(false)
      })
      expect(appendText.mock.calls).toEqual([['text of draft-1']])
      expect(onCopied).not.toHaveBeenCalled()
      expect(callOrderOf(QUEUED_DELETE)).toBeUndefined()
      expect(cardIds(hook)).toEqual(['draft-1'])
    })
  })

  describe('Stop leaves the queue alone', () => {
    const cancelled = { [CANCEL]: mutationOk({ cancelled: true, turnId: 'turn-1' }) }

    it('a capable Stop is a plain cancel; the cards stay and the queue reads as paused', async () => {
      host.reply(cancelled)
      const hook = await mountSession(
        CAPABLE,
        snapshotEvent({ runningTurn: true, queuedMessages: [DRAFT] })
      )
      await act(async () => {
        expect(await hook.current.cancelPrompt()).toBe(true)
      })
      // Exactly today's cancel: no withdrawal ask, no text owed back, nothing durable.
      const { params } = host.request(CANCEL)
      expect(Object.keys(params).sort()).toEqual(['envelope', 'turnId'])
      expect(params.turnId).toBe('turn-1')
      expect(appendText).not.toHaveBeenCalled()
      expect(AsyncStorage.setItem).not.toHaveBeenCalled()
      expect(hook.current.queued.cards.map((card) => card.messageId)).toEqual(['draft-1'])
      // The host's pause is the queue's, published beside the list; the card itself is not held.
      host.emit(batchEvent([DRAFT], [], { reason: 'stopped' }))
      expect(hook.current.queued.pause).toEqual({ reason: 'stopped' })
      expect(hook.current.queued.cards[0]).toMatchObject({
        messageId: 'draft-1',
        paused: false,
        caption: null
      })
      // A frame without the list leaves the pause alone; one that publishes the list states it.
      host.emit(batchEvent())
      expect(hook.current.queued.pause).toEqual({ reason: 'stopped' })
      host.emit(batchEvent([DRAFT], [], null))
      expect(hook.current.queued.pause).toBeNull()
    })

    it('shows no pause while Resume would send nothing: only returned, blocked or failed cards', async () => {
      const returned = queuedDraft({ messageId: 'r', state: 'returned', returnedReason: 'refused' })
      const behind = queuedDraft({ messageId: 'b', position: 2 })
      const failed = queuedDraft({ messageId: 'f', paused: true, pausedReason: 'send_failed' })
      const hook = await mountSession(CAPABLE, snapshotEvent({ queuedMessages: [] }))
      for (const list of [[returned], [returned, behind], [failed]]) {
        host.emit(batchEvent(list, [], { reason: 'stopped' }))
        expect(hook.current.queued.pause).toBeNull()
      }
      host.emit(batchEvent([failed, behind], [], { reason: 'stopped' }))
      expect(hook.current.queued.pause).toEqual({ reason: 'stopped' })
    })

    it('Resume lifts the pause through its RPC, and a refusal reaches the error banner', async () => {
      let refuse = false
      host.reply({
        [RESUME]: () =>
          refuse
            ? rpcOk({
                ok: false,
                refusal: { code: 'agent_session_operation_invalid', message: 'Could not resume.' }
              })
            : mutationOk({ resumed: true })
      })
      const hook = await mountSession(CAPABLE, snapshotEvent({ queuedMessages: [DRAFT] }))
      await act(async () => {
        expect(await hook.current.queued.resume()).toBe(true)
      })
      expect(Object.keys(host.request(RESUME).params)).toEqual(['envelope'])
      refuse = true
      await act(async () => {
        expect(await hook.current.queued.resume()).toBe(false)
      })
      expect(host.onSendError).toHaveBeenCalledWith(expect.any(String))
    })

    it('an incapable Stop is exactly today’s cancel', async () => {
      host.reply(cancelled)
      const hook = await mountSession(LEGACY, snapshotEvent({ runningTurn: true }))
      await act(async () => {
        expect(await hook.current.cancelPrompt()).toBe(true)
      })
      const { params } = host.request(CANCEL)
      expect(Object.keys(params).sort()).toEqual(['envelope', 'turnId'])
      expect(AsyncStorage.setItem).not.toHaveBeenCalled()
    })
  })
})
