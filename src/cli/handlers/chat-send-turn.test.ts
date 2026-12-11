import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HandlerContext } from '../dispatch'
import { agentJournalSubmissionKey } from '../../shared/agent-session-journal-item-key'
import { CHAT_HANDLERS } from './chat'

const SESSION = 'claude_0b1c2d3e_4f5a_4b6c_8d7e_9f0a1b2c3d4e'
const MESSAGE_KEY = agentJournalSubmissionKey('op-1')
const SESSION_ROW = { sessionId: SESSION, workspaceId: 'wt-1', agent: 'claude', status: 'idle' }

type Frame = { type: string; [key: string]: unknown }

function historyPage(items: unknown[], submissions?: unknown[]) {
  return {
    ok: true,
    page: { epoch: 'e1', fence: 7, items, submissions, hasOlder: false, window: {} }
  }
}

function turnRow(turnId: string, userItemId: string) {
  return { itemId: `item-${turnId}`, body: { kind: 'turn', turnId, state: 'running', userItemId } }
}

function finished(turnId: string, seq: number, scope?: Record<string, string>): Frame {
  return {
    seq,
    at: 1000 + seq,
    topic: 'chat',
    type: 'turn.finished',
    data: { sessionId: SESSION, turnId, ...scope }
  } as Frame
}

/** A host whose journal holds `before` until the send is accepted and `after` from then on. */
function host(
  journal: {
    before: unknown[]
    after: unknown[]
    turnId?: string | null
    turnItemId?: string
    queuedMessageId?: string | null
    submissionState?: () => 'pending' | 'accepted'
  },
  events: Frame[] = []
) {
  let accepted = false
  const call = vi.fn(async (method: string) => {
    if (method === 'agentSession.send') {
      accepted = true
    }
    const result =
      method === 'agentSession.send'
        ? {
            ok: true,
            replayed: false,
            fence: 7,
            cursor: { epoch: 'e1', sequence: 1 },
            value: {
              clientMessageId: 'op-1',
              ...(journal.turnId !== undefined ? { turnId: journal.turnId } : {}),
              ...(journal.turnItemId === undefined ? {} : { turnItemId: journal.turnItemId }),
              ...(journal.queuedMessageId === undefined
                ? {}
                : { queuedMessageId: journal.queuedMessageId })
            }
          }
        : historyPage(
            accepted ? journal.after : journal.before,
            accepted && journal.submissionState
              ? [{ clientMessageId: 'op-1', dispatchState: journal.submissionState() }]
              : undefined
          )
    return { id: 'r', ok: true as const, result, _meta: { runtimeId: 'rt' } }
  })
  const stream = vi.fn(
    async (
      method: string,
      _params: unknown,
      onFrame: (frame: unknown) => void,
      options?: { signal?: AbortSignal }
    ) => {
      if (method === 'events.subscribe') {
        onFrame({ type: 'ready', subscriptionId: 's', cursor: 1 })
        await new Promise((resolve) => setTimeout(resolve, 20))
        events.forEach(onFrame)
      } else {
        onFrame({ type: 'snapshot', sessions: [SESSION_ROW] })
      }
      await new Promise<void>((resolve) => {
        const { signal } = options ?? {}
        if (!signal || signal.aborted) {
          resolve()
        } else {
          signal.addEventListener('abort', () => resolve(), { once: true })
        }
      })
    }
  )
  return { isRemote: false, call, stream }
}

function sendContext(client: ReturnType<typeof host>, flags: Record<string, string | boolean>) {
  // SAFETY: the handler reads only flags, cwd, json and the client calls this fake implements
  return {
    flags: new Map(Object.entries({ session: SESSION, text: 'go', ...flags })),
    client,
    cwd: '/',
    json: true
  } as unknown as HandlerContext
}

let output: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  output = vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function printedResult(): Record<string, unknown> {
  const parsed: unknown = JSON.parse(String(output.mock.calls.at(-1)?.[0]))
  const result =
    typeof parsed === 'object' && parsed !== null && 'result' in parsed ? parsed.result : null
  return typeof result === 'object' && result !== null ? { ...result } : {}
}

describe('chat send turn id', () => {
  it('returns the id of the turn the host opened for the message', async () => {
    const client = host({
      before: [],
      after: [turnRow('t-old', 'earlier'), turnRow('t-41', MESSAGE_KEY)]
    })
    await CHAT_HANDLERS['chat send'](sendContext(client, {}))

    expect(printedResult()).toMatchObject({ clientMessageId: 'op-1', turnId: 't-41' })
    expect(client.stream).not.toHaveBeenCalled()
  })

  it.each(['confirmed-turn', null])(
    'uses the host turn receipt %s without polling history',
    async (turnId) => {
      const client = host({ before: [], after: [turnRow('unrelated', MESSAGE_KEY)], turnId })
      await CHAT_HANDLERS['chat send'](sendContext(client, {}))
      expect(printedResult()).toMatchObject({ clientMessageId: 'op-1', turnId })
      expect(client.call.mock.calls.map(([method]) => method)).toEqual([
        'agentSession.history',
        'agentSession.send'
      ])
    }
  )

  it('prints the queued message separately in JSON and text without a history lookup after the write', async () => {
    const client = host({
      before: [],
      after: [turnRow('wrong', MESSAGE_KEY)],
      turnId: null,
      queuedMessageId: 'op-1'
    })
    await CHAT_HANDLERS['chat send'](sendContext(client, {}))
    expect(printedResult()).toEqual({
      sessionId: SESSION,
      clientMessageId: 'op-1',
      turnId: null,
      queuedMessageId: 'op-1'
    })
    expect(client.call.mock.calls.map(([method]) => method)).toEqual([
      'agentSession.history',
      'agentSession.send'
    ])

    const textClient = host({ before: [], after: [], turnId: null, queuedMessageId: 'op-1' })
    await CHAT_HANDLERS['chat send']({ ...sendContext(textClient, {}), json: false })
    expect(output).toHaveBeenLastCalledWith(
      `sessionId: ${SESSION}\nclientMessageId: op-1\nqueuedMessageId: op-1`
    )
  })

  it('--wait uses the exact host row and epoch, then reads the answer once without polling', async () => {
    const client = host(
      {
        before: [],
        after: [
          {
            itemId: 'my-answer',
            turnScope: { kind: 'turn', turnItemId: 'my-turn' },
            body: {
              kind: 'message',
              role: 'assistant',
              blocks: [{ type: 'text', text: 'my answer' }]
            }
          },
          {
            itemId: 'other-answer',
            turnScope: { kind: 'turn', turnItemId: 'other-provider' },
            body: {
              kind: 'message',
              role: 'assistant',
              blocks: [{ type: 'text', text: 'not my answer' }]
            }
          }
        ],
        turnId: 'reused',
        turnItemId: 'my-turn',
        queuedMessageId: null
      },
      [
        finished('reused', 2, { epoch: 'e1', requestItemId: 'other-provider' }),
        finished('reused', 3, { epoch: 'e2', requestItemId: 'my-turn' }),
        finished('reused', 4, {
          epoch: 'e1',
          requestItemId: 'my-turn',
          sessionId: 'other-session'
        }),
        {
          seq: 5,
          at: 1005,
          topic: 'chat',
          type: 'turn.needs-input',
          data: {
            epoch: 'e1',
            sessionId: SESSION,
            turnId: 'reused',
            requestItemId: 'my-turn',
            requestId: 'approval-1'
          }
        }
      ]
    )
    await CHAT_HANDLERS['chat send'](sendContext(client, { wait: true, timeout: '1000' }))
    expect(printedResult()).toMatchObject({
      turnId: 'reused',
      status: 'needs-input',
      requestId: 'approval-1',
      lastAssistantMessage: 'my answer'
    })
    expect(client.call.mock.calls.map(([method]) => method)).toEqual([
      'agentSession.history',
      'agentSession.history',
      'agentSession.send',
      'agentSession.history'
    ])
  })

  it('--wait follows only the queued submission once accepted, not a prior finish or subagent turn', async () => {
    vi.useFakeTimers()
    let state: 'pending' | 'accepted' = 'pending'
    const client = host(
      {
        before: [],
        after: [
          { ...turnRow('child', MESSAGE_KEY), agentId: 'subagent' },
          turnRow('mine', MESSAGE_KEY)
        ],
        turnId: null,
        queuedMessageId: 'op-1',
        submissionState: () => state
      },
      [
        { seq: 2, at: 1002, topic: 'chat', type: 'turn.needs-input', data: { sessionId: SESSION } },
        finished('earlier', 3, { epoch: 'e1', requestItemId: 'item-earlier' }),
        finished('child', 4, { epoch: 'e1', requestItemId: 'item-child' }),
        finished('mine', 5, { epoch: 'e1', requestItemId: 'item-mine' })
      ]
    )
    const pending = CHAT_HANDLERS['chat send'](sendContext(client, { wait: true, timeout: '1000' }))
    await vi.advanceTimersByTimeAsync(20)
    expect(output).not.toHaveBeenCalled()
    state = 'accepted'
    await vi.advanceTimersByTimeAsync(250)
    await pending
    expect(printedResult()).toMatchObject({ turnId: 'mine', status: 'finished' })
    expect(
      client.call.mock.calls.filter(([method]) => method === 'agentSession.send')
    ).toHaveLength(1)
  })

  it('does not send again or try reading another turn when its reply is lost', async () => {
    const client = host({ before: [], after: [turnRow('wrong', MESSAGE_KEY)] })
    const answer = client.call.getMockImplementation()
    client.call.mockImplementation(async (method) => {
      if (method === 'agentSession.send') {
        throw new Error('disconnected after sending')
      }
      return answer!(method)
    })
    await expect(CHAT_HANDLERS['chat send'](sendContext(client, {}))).rejects.toThrow(
      'disconnected after sending'
    )
    expect(client.call.mock.calls.map(([method]) => method)).toEqual([
      'agentSession.history',
      'agentSession.send'
    ])
    expect(output).not.toHaveBeenCalled()
  })

  it('--wait settles on the turn it started, not on an earlier one finishing first', async () => {
    const client = host(
      {
        before: [turnRow('t-earlier', 'earlier')],
        after: [turnRow('t-earlier', 'earlier'), turnRow('t-mine', MESSAGE_KEY)]
      },
      [finished('t-earlier', 3), finished('t-stray', 4), finished('t-mine', 5)]
    )
    await CHAT_HANDLERS['chat send'](sendContext(client, { wait: true, timeout: '5000' }))

    expect(printedResult()).toMatchObject({ turnId: 't-mine', status: 'finished' })
  })

  it('--wait does not settle on a turn the journal already held before the send', async () => {
    const earlier = [turnRow('t-earlier', 'earlier')]
    const client = host({ before: earlier, after: earlier }, [finished('t-earlier', 3)])

    await expect(
      CHAT_HANDLERS['chat send'](sendContext(client, { wait: true, timeout: '100' }))
    ).rejects.toMatchObject({ code: 'timeout' })
  })

  it('--wait settles on its turn when that turn finishes before the journal names it', async () => {
    const client = host({ before: [], after: [turnRow('t-mine', MESSAGE_KEY)] }, [
      finished('t-stray', 3),
      finished('t-mine', 4)
    ])
    const answer = client.call.getMockImplementation()
    let sent = false
    client.call.mockImplementation(async (method: string) => {
      if (method === 'agentSession.history' && sent) {
        await new Promise((resolve) => setTimeout(resolve, 80))
      }
      sent ||= method === 'agentSession.send'
      return answer ? answer(method) : (undefined as never)
    })
    await CHAT_HANDLERS['chat send'](sendContext(client, { wait: true, timeout: '5000' }))

    expect(printedResult()).toMatchObject({ turnId: 't-mine', status: 'finished' })
  })

  it('--wait ignores a finish that names no turn once the journal has named the turn', async () => {
    const noTurn: Frame = {
      seq: 3,
      at: 1003,
      topic: 'chat',
      type: 'turn.finished',
      data: { sessionId: SESSION }
    }
    const client = host({ before: [], after: [turnRow('t-mine', MESSAGE_KEY)] }, [
      noTurn,
      finished('t-mine', 4)
    ])
    await CHAT_HANDLERS['chat send'](sendContext(client, { wait: true, timeout: '5000' }))

    expect(printedResult()).toMatchObject({ turnId: 't-mine', status: 'finished' })
  })

  it('--wait settles on a needs-input event that arrives before the send reply', async () => {
    const needsInput: Frame = {
      seq: 3,
      at: 1003,
      topic: 'chat',
      type: 'turn.needs-input',
      data: { sessionId: SESSION, requestId: 'req-1' }
    }
    const client = host({ before: [], after: [turnRow('t-mine', MESSAGE_KEY)] }, [needsInput])
    const answer = client.call.getMockImplementation()
    client.call.mockImplementation(async (method: string) => {
      if (method === 'agentSession.send') {
        await new Promise((resolve) => setTimeout(resolve, 80))
      }
      return answer ? answer(method) : (undefined as never)
    })
    await CHAT_HANDLERS['chat send'](sendContext(client, { wait: true, timeout: '5000' }))

    expect(printedResult()).toMatchObject({
      turnId: 't-mine',
      status: 'needs-input',
      requestId: 'req-1'
    })
  })
})
