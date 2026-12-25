import { act } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionQueuedMessage } from '../../../src/shared/agent-session-wire'
import { formatScreenContextEnvelope } from '../../../src/shared/avatar/avatar-envelopes'
import { agentSessionSendBodyFingerprint } from '../../../src/shared/structured-agent-session-send-mutation'
import { queuedMessageWithEdit } from '../../../src/shared/queued-message-edit'
import { rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcClient } from '../transport/rpc-client'
import type { RpcResponse } from '../transport/types'
import { markRpcDeliveryUnknown } from '../transport/rpc-delivery-ambiguity'
import type { MobileStructuredAgentSessionArgs } from './mobile-structured-agent-session-contract'
import { structuredSessionHost } from './mobile-structured-session.test-fixture'
import {
  CAPABLE,
  SESSION_ID,
  acceptedSubmission,
  batchEvent,
  fieldsOf,
  mutationOk,
  queuedDraft,
  snapshotEvent
} from './use-mobile-structured-agent-session-queued.test-fixture'

function withText(body: AgentSessionQueuedMessage['body'], text: string) {
  const edited = queuedMessageWithEdit(body, { text })
  if (!edited.ok) {
    throw new Error(edited.reason)
  }
  return edited.body
}

const HOLD = 'agentSession.queuedMessageEditHold'
const UPDATE = 'agentSession.queuedMessageUpdate'
const DELETE = 'agentSession.queuedMessageDelete'
const GONE_NOTICE = 'This message was already sent or removed. Your edit is in the chat box.'
const SCREEN_CONTEXT = `${formatScreenContextEnvelope({
  windowId: 'mobile',
  label: 'Folder workspace',
  view: 'terminal',
  worktreeId: 'folder-1',
  hostId: 'remote-host',
  tab: null,
  file: null
})}\n`
const avatarDraft = () =>
  queuedDraft({
    messageId: 'avatar-card',
    body: {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: `${SCREEN_CONTEXT}original` }]
    }
  })

describe('mobile in-place queued Edit', () => {
  const append = vi.fn(() => true)
  const resolved = vi.fn()
  let host: ReturnType<typeof structuredSessionHost>
  let hook: Awaited<ReturnType<typeof host.mount>>
  const editArgs = (editSupport: boolean | null): Partial<MobileStructuredAgentSessionArgs> => ({
    hostSupport:
      editSupport === null
        ? null
        : { ...CAPABLE, queuedMessages: false, queuedMessageEdit: editSupport }
  })
  const actions = () => host.calls(HOLD).map(([, params]) => fieldsOf(params).action)

  async function mount(message: AgentSessionQueuedMessage, editSupport: boolean | null = true) {
    vi.clearAllMocks()
    host = structuredSessionHost({
      [HOLD]: rpcOk({
        status: 'held',
        fingerprint: 'fp',
        leaseDurationMs: 120_000,
        remainingMs: 120_000
      }),
      [UPDATE]: mutationOk({
        status: 'updated',
        messageId: message.messageId,
        fingerprint: 'new'
      })
    })
    hook = await host.mount(
      { ...editArgs(editSupport), appendComposerText: append, onActionResolved: resolved },
      snapshotEvent({ queuedMessages: [message], runningTurn: true })
    )
    if (editSupport !== null) {
      await act(async () => {
        expect(await hook.current.queued.edit!(message.messageId)).toBe(true)
      })
    }
  }
  afterEach(() => {
    vi.useRealTimers()
  })

  it('waits for the capability probe before offering the legacy fallback', async () => {
    await mount(queuedDraft({ messageId: 'draft-1' }), null)
    expect(hook.current.queued.edit).toBeUndefined()
    expect([...host.calls(DELETE), ...host.calls(HOLD)]).toEqual([])
    await hook.update(editArgs(false))
    expect(hook.current.queued.edit).toEqual(expect.any(Function))
  })

  it('holds and renews a card while typing, saves its text without replacing images, and cancels in place', async () => {
    const message = queuedDraft({
      messageId: 'image-card',
      position: 7,
      body: {
        kind: 'message',
        role: 'user',
        blocks: [
          { type: 'text', text: 'original' },
          { type: 'image-ref', path: '/images/snapshot.png' }
        ]
      }
    })
    vi.useFakeTimers()
    await mount(message)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })
    const acquire = fieldsOf(host.calls(HOLD)[0]?.[1])
    expect(acquire).toMatchObject({
      sessionId: SESSION_ID,
      messageId: 'image-card',
      action: 'acquire',
      expectedBodyFingerprint: agentSessionSendBodyFingerprint(SESSION_ID, message.body)
    })
    expect(fieldsOf(host.calls(HOLD)[1]?.[1])).toMatchObject({
      action: 'renew',
      editId: acquire.editId
    })
    act(() => hook.current.queued.editor!.change('edited'))
    await act(async () => {
      expect(await hook.current.queued.editor!.save()).toBe(true)
    })
    const [update] = host.calls(UPDATE)
    expect(fieldsOf(update?.[1])).toMatchObject({
      messageId: 'image-card',
      text: 'edited',
      expectedBodyFingerprint: acquire.expectedBodyFingerprint
    })
    expect(fieldsOf(update?.[1])).not.toHaveProperty('body')
    const body = withText(message.body, 'edited')
    host.emit(batchEvent([{ ...message, body }]))
    expect(hook.current.queued.cards).toMatchObject([{ messageId: 'image-card', text: 'edited' }])
    expect(body.blocks).toContainEqual({ type: 'image-ref', path: '/images/snapshot.png' })
    expect(hook.current.queued.editor).toBeUndefined()
    expect(fieldsOf(host.calls(HOLD).at(-1)?.[1])).toMatchObject({
      action: 'release',
      editId: acquire.editId
    })
    await act(async () => {
      await hook.current.queued.edit!('image-card')
    })
    act(() => hook.current.queued.editor!.change('cancelled'))
    await act(async () => hook.current.queued.editor!.cancel())
    expect(hook.current.queued.cards[0]?.text).toBe('edited')
    expect(host.calls(DELETE)).toEqual([])
    expect(append).not.toHaveBeenCalled()
  })

  it('shows and edits only the words of an avatar message, keeping its screen context', async () => {
    const message = avatarDraft()
    await mount(message)
    expect(hook.current.queued.cards[0]?.text).toBe('original')
    expect(hook.current.queued.editor?.text).toBe('original')
    act(() => hook.current.queued.editor!.change(''))
    expect(hook.current.queued.editor?.canSave).toBe(false)
    act(() => hook.current.queued.editor!.change('edited'))
    await act(async () => {
      expect(await hook.current.queued.editor!.save()).toBe(true)
    })
    expect(fieldsOf(host.calls(UPDATE)[0]?.[1])).toMatchObject({
      messageId: 'avatar-card',
      text: `${SCREEN_CONTEXT}edited`
    })
  })

  it('hands a stale Save to the composer and reopens on the newer text; keeps an unconfirmed one', async () => {
    const message = queuedDraft({ messageId: 'draft-1' })
    await mount(message)
    const newer = withText(message.body, 'edited elsewhere')
    host.sendRequest.mockImplementation(async (method) => {
      if (method !== UPDATE) {
        return rpcOk({ status: 'held' })
      }
      host.emit(batchEvent([{ ...message, body: newer }]))
      return mutationOk({ status: 'changed', messageId: 'draft-1' })
    })
    act(() => hook.current.queued.editor!.change('my text'))
    await act(async () => {
      expect(await hook.current.queued.editor!.save()).toBe(false)
    })
    expect(append).toHaveBeenCalledWith('my text')
    expect(host.onSendError).toHaveBeenCalledWith(
      'This message changed while you were editing. Your edit is in the chat box.'
    )
    expect(hook.current.queued.editor).toMatchObject({
      messageId: 'draft-1',
      text: 'edited elsewhere'
    })
    act(() => hook.current.queued.editor!.change('saved text'))
    const body = withText(message.body, 'saved text')
    host.sendRequest.mockImplementation(async (method) => {
      if (method === UPDATE) {
        host.emit(batchEvent([{ ...message, body }]))
        throw markRpcDeliveryUnknown(new Error('reply lost'))
      }
      return rpcOk({ status: 'held' })
    })
    await act(async () => {
      await hook.current.queued.editor!.save()
    })
    expect(hook.current.queued.editor?.text).toBe('saved text')
    expect(hook.current.queued.cards[0]?.text).toBe('saved text')
    const retry = host.calls(UPDATE).at(-1)
    expect(fieldsOf(retry?.[1]).expectedBodyFingerprint).toBe(
      agentSessionSendBodyFingerprint(SESSION_ID, newer)
    )
    expect(host.onSendError).toHaveBeenCalledTimes(1)
    expect(append).toHaveBeenCalledTimes(1)
  })

  it('abandons unsaved typing and releases the hold when changing chats', async () => {
    await mount(queuedDraft({ messageId: 'draft-1' }))
    act(() => hook.current.queued.editor!.change('unsaved'))
    await hook.update({ sessionId: 'other-chat' })
    expect(append).not.toHaveBeenCalled()
    expect(hook.current.queued.editor).toBeUndefined()
    expect(actions()).toEqual(['acquire', 'release'])
  })

  it.each(['updated', 'changed', 'gone'] as const)(
    'ignores a deferred %s reply after leaving the chat',
    async (status) => {
      const message = queuedDraft({ messageId: 'deferred-card' })
      await mount(message)
      let answer: ((response: RpcResponse) => void) | undefined
      host.sendRequest.mockImplementation((method) =>
        method === UPDATE
          ? new Promise<RpcResponse>((resolve) => {
              answer = resolve
            })
          : Promise.resolve(rpcOk({ status: 'held' }))
      )
      act(() => hook.current.queued.editor!.change('edited in place'))
      let save: Promise<boolean> | undefined
      act(() => {
        save = hook.current.queued.editor!.save()
      })
      expect(hook.current.queued.editor!.saving).toBe(true)
      await hook.update({ sessionId: 'other-chat' })
      expect(append).not.toHaveBeenCalled()
      await act(async () => {
        answer?.(mutationOk({ status, messageId: message.messageId, fingerprint: 'new' }))
        await save
      })
      expect(append).not.toHaveBeenCalled()
      expect(host.onSendError).not.toHaveBeenCalled()
      expect(resolved).not.toHaveBeenCalled()
      expect(hook.current.queued.editor).toBeUndefined()
    }
  )

  it('retires a removed card during Save and ignores its late refusal while editing another card', async () => {
    const message = queuedDraft({ messageId: 'lost-reply-card' })
    const nextMessage = queuedDraft({ messageId: 'next-card', position: 2 })
    await mount(message)
    host.emit(batchEvent([message, nextMessage]))
    expect(hook.current.queued.cards.map((card) => card.messageId)).toEqual([
      message.messageId,
      nextMessage.messageId
    ])
    let answer: ((response: RpcResponse) => void) | undefined
    host.sendRequest.mockImplementation((method) =>
      method === UPDATE
        ? new Promise<RpcResponse>((resolve) => {
            answer = resolve
          })
        : Promise.resolve(rpcOk({ status: 'held' }))
    )
    act(() => hook.current.queued.editor!.change('submitted edit'))
    let save: Promise<boolean> | undefined
    act(() => {
      save = hook.current.queued.editor!.save()
    })
    expect(hook.current.queued.editor?.saving).toBe(true)
    host.emit(batchEvent([nextMessage]))
    expect(hook.current.queued.editor).toBeUndefined()
    await act(async () => {
      expect(await hook.current.queued.edit!(nextMessage.messageId)).toBe(true)
    })
    act(() => hook.current.queued.editor!.change('next edit'))
    await act(async () => {
      answer?.(
        rpcOk({
          ok: false,
          refusal: { code: 'agent_session_operation_invalid', message: 'Could not edit.' }
        })
      )
      expect(await save).toBe(false)
    })
    expect(hook.current.queued.editor).toMatchObject({
      messageId: nextMessage.messageId,
      text: 'next edit',
      saving: false
    })
    expect(append).not.toHaveBeenCalled()
    expect(host.onSendError).not.toHaveBeenCalled()
    expect(resolved).not.toHaveBeenCalled()
  })

  it('keeps a refused Save in the editor and closes only when the published card is gone', async () => {
    const message = queuedDraft({ messageId: 'refused-card' })
    await mount(message)
    host.sendRequest.mockImplementation(async (method) =>
      method === UPDATE
        ? rpcOk({
            ok: false,
            refusal: { code: 'agent_session_operation_invalid', message: 'Could not edit.' }
          })
        : rpcOk({ status: 'held' })
    )
    act(() => hook.current.queued.editor!.change('keep this text'))
    await act(async () => {
      expect(await hook.current.queued.editor!.save()).toBe(false)
    })
    expect(hook.current.queued.editor?.text).toBe('keep this text')
    expect(hook.current.queued.editor?.saving).toBe(false)
    expect(host.onSendError).toHaveBeenCalledTimes(1)
    expect(append).not.toHaveBeenCalled()
    host.emit(batchEvent([]))
    expect(hook.current.queued.editor).toBeUndefined()
  })

  /** The host's hand-off of `message`, holding `body`. */
  const sentHolding = (
    message: AgentSessionQueuedMessage,
    body: AgentSessionQueuedMessage['body']
  ) => ({
    ...acceptedSubmission('sent-1', message.messageId),
    payloadFingerprint: agentSessionSendBodyFingerprint(SESSION_ID, body)
  })

  it.each(['sent', 'removed'] as const)(
    'moves typing to the composer when its card was %s meanwhile',
    async (outcome) => {
      const message = queuedDraft({ messageId: 'draft-1' })
      await mount(message)
      act(() => hook.current.queued.editor!.change('a longer version'))
      host.emit(batchEvent([], outcome === 'sent' ? [sentHolding(message, message.body)] : []))
      expect(hook.current.queued.editor).toBeUndefined()
      expect(append).toHaveBeenCalledExactlyOnceWith('a longer version')
      expect(host.onSendError).toHaveBeenCalledExactlyOnceWith(GONE_NOTICE)
    }
  )

  it('closes an untouched editor quietly when its card leaves', async () => {
    await mount(queuedDraft({ messageId: 'draft-1' }))
    host.emit(batchEvent([]))
    expect(hook.current.queued.editor).toBeUndefined()
    expect(append).not.toHaveBeenCalled()
    expect(host.onSendError).not.toHaveBeenCalled()
  })

  it('moves only the words typed over an avatar message, not its screen context', async () => {
    const message = avatarDraft()
    await mount(message)
    act(() => hook.current.queued.editor!.change('edited'))
    host.emit(batchEvent([], [sentHolding(message, message.body)]))
    expect(hook.current.queued.editor).toBeUndefined()
    expect(append).toHaveBeenCalledExactlyOnceWith('edited')
    expect(host.onSendError).toHaveBeenCalledExactlyOnceWith(GONE_NOTICE)
  })

  it.each(['original', 'edited'])(
    'copies nothing when an avatar message leaves already holding "%s"',
    async (words) => {
      const message = avatarDraft()
      await mount(message)
      act(() => hook.current.queued.editor!.change(words))
      const sent = withText(message.body, `${SCREEN_CONTEXT}${words}`)
      // The unedited card is removed, so only the words comparison can keep it quiet.
      host.emit(batchEvent([], words === 'original' ? [] : [sentHolding(message, sent)]))
      expect(hook.current.queued.editor).toBeUndefined()
      expect(append).not.toHaveBeenCalled()
      expect(host.onSendError).not.toHaveBeenCalled()
    }
  )

  it('does not copy text the card went out holding after a Save whose reply was lost', async () => {
    const message = queuedDraft({ messageId: 'draft-1' })
    await mount(message)
    host.sendRequest.mockImplementation(async (method) => {
      if (method === UPDATE) {
        throw markRpcDeliveryUnknown(new Error('reply lost'))
      }
      return rpcOk({ status: 'held' })
    })
    act(() => hook.current.queued.editor!.change('saved text'))
    await act(async () => {
      expect(await hook.current.queued.editor!.save()).toBe(false)
    })
    expect(hook.current.queued.editor?.text).toBe('saved text')
    host.emit(batchEvent([], [sentHolding(message, withText(message.body, 'saved text'))]))
    expect(hook.current.queued.editor).toBeUndefined()
    expect(append).not.toHaveBeenCalled()
    expect(host.onSendError).not.toHaveBeenCalled()
  })

  it.each(['before', 'after'] as const)(
    'moves typing to the composer when Save answers gone %s the list drops the card',
    async (order) => {
      const message = queuedDraft({ messageId: 'draft-1' })
      await mount(message)
      let answer: ((response: RpcResponse) => void) | undefined
      host.sendRequest.mockImplementation((method) =>
        method === UPDATE
          ? new Promise<RpcResponse>((resolve) => {
              answer = resolve
            })
          : Promise.resolve(rpcOk({ status: 'held' }))
      )
      act(() => hook.current.queued.editor!.change('a longer version'))
      let save: Promise<boolean> | undefined
      act(() => {
        save = hook.current.queued.editor!.save()
      })
      if (order === 'after') {
        host.emit(batchEvent([], [sentHolding(message, message.body)]))
        expect(hook.current.queued.editor).toBeUndefined()
        expect(append).not.toHaveBeenCalled()
      }
      await act(async () => {
        answer?.(mutationOk({ status: 'gone', messageId: 'draft-1', disposition: 'dispatched' }))
        expect(await save).toBe(false)
      })
      host.emit(batchEvent([]))
      expect(hook.current.queued.editor).toBeUndefined()
      expect(append).toHaveBeenCalledExactlyOnceWith('a longer version')
      expect(host.onSendError).toHaveBeenCalledExactlyOnceWith(GONE_NOTICE)
      expect(resolved).not.toHaveBeenCalled()
    }
  )

  it('moves typing to the composer when the hold answers that the card is gone', async () => {
    await mount(queuedDraft({ messageId: 'draft-1' }))
    act(() => hook.current.queued.editor!.cancel())
    let answerHold: ((response: RpcResponse) => void) | undefined
    host.sendRequest.mockImplementation((method, params) =>
      method === HOLD && fieldsOf(params).action === 'acquire'
        ? new Promise<RpcResponse>((resolve) => {
            answerHold = resolve
          })
        : Promise.resolve(rpcOk({ status: 'held' }))
    )
    await act(async () => {
      await hook.current.queued.edit!('draft-1')
    })
    act(() => hook.current.queued.editor!.change('a longer version'))
    await act(async () => answerHold?.(rpcOk({ status: 'gone' })))
    expect(hook.current.queued.editor).toBeUndefined()
    expect(append).toHaveBeenCalledExactlyOnceWith('a longer version')
    expect(host.onSendError).toHaveBeenCalledExactlyOnceWith(GONE_NOTICE)
  })

  it('keeps exact typing through disconnect and reacquires the hold on the replacement transport', async () => {
    vi.useFakeTimers()
    await mount(queuedDraft({ messageId: 'reconnect-card' }))
    const text = 'unsaved text\nwith spacing  and 🐈'
    act(() => hook.current.queued.editor!.change(text))
    await hook.update({ connected: false, client: null })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })
    expect(hook.current.queued.editor?.text).toBe(text)
    const replacement = rpcTestClient(() => rpcOk({}))
    const reconnectedRequest = vi.fn<RpcClient['sendRequest']>(async (method, params) =>
      method === HOLD
        ? rpcOk({ status: fieldsOf(params).action === 'renew' ? 'expired' : 'held' })
        : rpcOk({ models: [], current: {} })
    )
    await hook.update({ client: { ...replacement, sendRequest: reconnectedRequest } })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })
    expect(hook.current.queued.editor?.text).toBe(text)
    expect(
      reconnectedRequest.mock.calls
        .filter(([method]) => method === HOLD)
        .map(([, params]) => fieldsOf(params).action)
    ).toEqual(['renew', 'acquire'])
    expect(host.onSendError).not.toHaveBeenCalled()
    expect(append).not.toHaveBeenCalled()
    await act(async () => hook.current.queued.editor!.cancel())
    await hook.update({ connected: false, client: null })
    const calls = reconnectedRequest.mock.calls.length
    await act(async () => {
      expect(await hook.current.queued.edit!('reconnect-card')).toBe(false)
    })
    expect(host.onSendError).toHaveBeenCalledExactlyOnceWith('Reconnect to edit.')
    expect(hook.current.queued.editor).toBeUndefined()
    expect(reconnectedRequest).toHaveBeenCalledTimes(calls)
  })

  it('submits Save while hold acquisition is still pending', async () => {
    const message = queuedDraft({ messageId: 'save-before-hold' })
    await mount(message)
    act(() => hook.current.queued.editor!.cancel())
    let answerHold: ((response: RpcResponse) => void) | undefined
    host.sendRequest.mockImplementation((method, params) =>
      method === HOLD && fieldsOf(params).action === 'acquire'
        ? new Promise<RpcResponse>((resolve) => {
            answerHold = resolve
          })
        : method === HOLD
          ? Promise.resolve(rpcOk({ status: 'held' }))
          : Promise.resolve(
              mutationOk({ status: 'updated', messageId: message.messageId, fingerprint: 'new' })
            )
    )
    await act(async () => {
      await hook.current.queued.edit!(message.messageId)
    })
    act(() => hook.current.queued.editor!.change('saved without hold reply'))
    await act(async () => {
      expect(await hook.current.queued.editor!.save()).toBe(true)
    })
    expect(hook.current.queued.editor).toBeUndefined()
    expect(answerHold).toBeDefined()
    await act(async () => answerHold?.(rpcOk({ status: 'held' })))
    expect(append).not.toHaveBeenCalled()
  })
})
