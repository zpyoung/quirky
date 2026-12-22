// A structured send is one record under the id the host records it under, drawn by the shared
// projection until its row lands and settled by the host's own record of it, never by its text.

import { act } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '../../../src/shared/agent-session-journal-item-key'
import type {
  AgentJournalDispatchState,
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../src/shared/agent-session-journal-types'
import type { AgentSessionQueuedMessage } from '../../../src/shared/agent-session-wire'
import { DISPATCH_REJECTED_CANCELLED } from '../../../src/shared/structured-agent-session-dispatch-rejection'
import { mountHook } from '../test-support/mounted-react'
import { journalSnapshot, structuredSessionHost } from './mobile-structured-session.test-fixture'
import {
  acceptedSubmission,
  fieldsOf,
  mutationOk,
  queuedDraft
} from './use-mobile-structured-agent-session-queued.test-fixture'
import { useMobileStructuredSends } from './use-mobile-structured-sends'

const UNCONFIRMED = 'Delivery unconfirmed — check chat before retrying'

function recorded(
  clientMessageId: string,
  dispatchState: AgentJournalDispatchState = 'accepted',
  overrides: Partial<AgentJournalSubmission> = {}
): AgentJournalSubmission {
  return {
    ...acceptedSubmission(clientMessageId),
    providerItemId: null,
    dispatchState,
    ...overrides
  }
}

function userRow(clientMessageId: string, text: string, sequence: number): AgentJournalRenderItem {
  return {
    itemId: agentJournalSubmissionKey(clientMessageId),
    revision: 1,
    sequence,
    observedAt: sequence,
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
  }
}

const journal = (items: AgentJournalRenderItem[], submissions: AgentJournalSubmission[]) =>
  journalSnapshot(items, 0, submissions)

describe('a structured send in the open chat', () => {
  let answer: (id: string) => unknown
  beforeEach(() => {
    answer = (id) => ({ clientMessageId: id, submission: recorded(id) })
  })

  /** A mounted session whose sends are answered as a real host answers: under the sent id. */
  async function mount() {
    let id = ''
    const host = structuredSessionHost({
      'agentSession.send': (params) => {
        id = String(fieldsOf(fieldsOf(params).envelope).clientOperationId)
        return mutationOk(answer(id))
      }
    })
    const hook = await host.mount({}, journal([], []))
    const send = async (text: string, attachments?: { path: string; previewUri: string }[]) => {
      await act(async () => {
        await hook.current.sendWithOutcome(
          text,
          attachments?.map((attachment) => attachment.previewUri),
          undefined,
          attachments
        )
      })
      return id
    }
    const shown = () =>
      hook.current.session.messages.map((message) => [
        message.id,
        message.blocks.find((block) => block.type === 'text')?.text,
        ...(message.unsent ? ['unsent'] : [])
      ])
    return { host, hook, send, shown }
  }

  it('draws one bubble under its own id until its row lands, then only the row', async () => {
    const { host, hook, send, shown } = await mount()
    const id = await send('hello')
    const row = agentJournalSubmissionKey(id)
    expect(shown()).toEqual([[row, 'hello']])

    // A reload that has not recorded it yet keeps the bubble.
    host.emit(journal([], []))
    expect(shown()).toEqual([[row, 'hello']])

    host.emit(journal([userRow(id, 'hello', 1)], [recorded(id)]))
    expect(shown()).toEqual([[row, 'hello']])
    expect(hook.current.session.messages[0]?.timestamp).toBe(1)
    expect(host.onSendError).not.toHaveBeenCalled()
  })

  it.each([false, true])(
    'forgets an acknowledged off-page echo after reconnect (snapshot beats reply: %s)',
    async (snapshotFirst) => {
      const { host, send, shown } = await mount()
      const snapshot = journal([userRow('newest', 'newest reply', 401)], [])
      snapshot.page.liveCursor = { epoch: 'epoch-1', sequence: 401 }
      snapshot.page.window.nextCursor = snapshot.page.liveCursor
      snapshot.page.hasOlder = true
      if (snapshotFirst) {
        answer = (id) => {
          host.emit(snapshot)
          return { clientMessageId: id, submission: recorded(id) }
        }
      }
      const id = await send('sent before background streaming')
      if (!snapshotFirst) {
        expect(shown()).toEqual([
          [agentJournalSubmissionKey(id), 'sent before background streaming']
        ])
        host.emit(snapshot)
      }
      expect(shown()).toEqual([[agentJournalSubmissionKey('newest'), 'newest reply']])
      // A later page must not resurrect the echo that the authoritative read superseded.
      host.emit(journal([], []))
      expect(shown()).toEqual([])
      expect(host.onSendError).not.toHaveBeenCalled()
    }
  )

  // Same words as a not-sent row: once recorded, the resend is one bubble and hides the earlier copy.
  it('resends the words of a not-sent row as one bubble, with no stray copy', async () => {
    const failed = recorded('failed', 'rejected', { resolvedAt: 5, submittedAt: 4 })
    const { host, send, shown } = await mount()
    host.emit(journal([userRow('failed', 'hi', 1)], [failed]))
    expect(shown()).toEqual([[agentJournalSubmissionKey('failed'), 'hi', 'unsent']])

    const id = await send('hi')
    const resent = { ...recorded(id), submittedAt: 20 }
    host.emit(journal([userRow('failed', 'hi', 1), userRow(id, 'hi', 2)], [failed, resent]))
    expect(shown()).toEqual([[agentJournalSubmissionKey(id), 'hi']])
    expect(host.onSendError).not.toHaveBeenCalled()
  })

  it('draws nothing for a send whose answer was lost', async () => {
    const { send, shown } = await mount()
    answer = (id) => ({ clientMessageId: id, submission: recorded(id, 'unknown') })
    await send('maybe')
    expect(shown()).toEqual([])
  })

  it('draws nothing of its own for a send the host keeps as a card', async () => {
    const { send, shown } = await mount()
    answer = (id) => ({
      clientMessageId: id,
      queued: { messageId: id, state: 'waiting', position: 1 }
    })
    await send('later')
    expect(shown()).toEqual([])
  })

  it('leaves a send a Stop took back to its row and stop row', async () => {
    const { host, hook, send } = await mount()
    const withdrawn = (id: string) =>
      recorded(id, 'rejected', { reason: DISPATCH_REJECTED_CANCELLED, resolvedAt: 11 })
    answer = (id) => ({ clientMessageId: id, submission: withdrawn(id) })
    const id = await send('stop me')
    host.emit(journal([userRow(id, 'stop me', 1)], [withdrawn(id)]))
    expect(hook.current.session.messages.map((message) => message.id)).toEqual([
      agentJournalSubmissionKey(id),
      `stopped-before-start:${agentJournalSubmissionKey(id)}`
    ])
  })

  it("shows this phone's photo on the bubble, the landed row and a not-sent row", async () => {
    const { host, hook, send, shown } = await mount()
    const id = await send('look', [{ path: '/host/a.jpg', previewUri: 'file:///a.jpg' }])
    const row = agentJournalSubmissionKey(id)
    expect(hook.current.imagePreviewsByMessageId).toEqual({ [row]: ['file:///a.jpg'] })
    expect(hook.current.session.messages[0]?.blocks).toContainEqual({
      type: 'image-ref',
      path: '/host/a.jpg'
    })

    host.emit(journal([userRow(id, 'look', 1)], [recorded(id, 'rejected')]))
    expect(shown()).toEqual([[row, 'look', 'unsent']])
    expect(hook.current.imagePreviewsByMessageId).toEqual({ [row]: ['file:///a.jpg'] })
  })
})

describe('a structured send whose answer was lost', () => {
  const onSendError = vi.fn()
  type Props = {
    sessionKey: string
    submissions?: AgentJournalSubmission[]
    queuedMessages?: AgentSessionQueuedMessage[]
  }

  function mount(initial: Props = { sessionKey: 'a' }) {
    return mountHook(
      (props: Props) =>
        useMobileStructuredSends({
          sessionKey: props.sessionKey,
          submissions: props.submissions ?? [],
          queuedMessages: props.queuedMessages ?? null,
          onSendError
        }),
      initial
    )
  }

  type Sends = ReturnType<typeof mount>

  const message = (clientMessageId: string) => ({
    clientMessageId,
    body: { kind: 'message' as const, role: 'user' as const, blocks: [] },
    queuedAt: 1
  })

  const hold = (sends: Sends, id: string) => act(() => sends.current.hold(message(id)))
  const drawn = (sends: Sends) => sends.current.optimistic.map((send) => send.clientMessageId)
  const passThirtySeconds = () => act(() => void vi.advanceTimersByTime(30_000))

  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
  })

  afterEach(() => vi.useRealTimers())

  it('is never drawn, and says so once if the host never shows it', () => {
    const sends = mount()
    hold(sends, 'lost')
    expect(drawn(sends)).toEqual([])
    act(() => sends.current.accept(message('next')))
    sends.rerender({ sessionKey: 'a', submissions: [recorded('other')] })
    expect(drawn(sends)).toEqual(['next'])
    passThirtySeconds()
    expect(drawn(sends)).toEqual(['next'])
    expect(onSendError).toHaveBeenCalledTimes(1)
    expect(onSendError).toHaveBeenCalledWith(UNCONFIRMED)
  })

  it.each([
    ['recorded', { submissions: [recorded('lost')] }],
    ['held as a card', { queuedMessages: [queuedDraft({ messageId: 'lost' })] }],
    ['handed off from its card', { submissions: [acceptedSubmission('next', 'lost')] }]
  ])('stays quiet once the host shows it %s', (_case, shownBy) => {
    const sends = mount()
    hold(sends, 'lost')
    sends.rerender({ sessionKey: 'a', ...shownBy })
    expect(vi.getTimerCount()).toBe(0)
    expect(drawn(sends)).toEqual([])
    passThirtySeconds()
    expect(onSendError).not.toHaveBeenCalled()
  })

  // Already recorded before the lost answer came back.
  it('stays quiet when the record beat the answer', () => {
    const sends = mount({ sessionKey: 'a', submissions: [recorded('lost')] })
    hold(sends, 'lost')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps its hold while another chat is open, and settles it back in its own', () => {
    const sends = mount()
    hold(sends, 'lost')
    sends.rerender({ sessionKey: 'b', submissions: [recorded('other')] })
    act(() => void vi.advanceTimersByTime(5_000))
    sends.rerender({ sessionKey: 'a', submissions: [recorded('lost')] })
    passThirtySeconds()
    expect(onSendError).not.toHaveBeenCalled()
  })

  it('stops its deadline when the chat screen goes away', () => {
    const sends = mount()
    hold(sends, 'lost')
    sends.unmount()
    expect(vi.getTimerCount()).toBe(0)
    passThirtySeconds()
    expect(onSendError).not.toHaveBeenCalled()
  })

  it('ignores an answer lost after the chat screen went away', () => {
    const sends = mount()
    sends.unmount()
    hold(sends, 'lost')
    expect(vi.getTimerCount()).toBe(0)
  })
})
