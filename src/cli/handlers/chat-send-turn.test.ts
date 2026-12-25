import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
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

function finished(turnId: string, seq: number): Frame {
  return {
    seq,
    at: 1000 + seq,
    topic: 'chat',
    type: 'turn.finished',
    data: { sessionId: SESSION, turnId }
  } as Frame
}

type Journal = { before: unknown[]; after: unknown[]; submissions?: unknown[] }

/** A host whose journal holds `before` until the send is accepted and `after` from then on. */
function host(journal: Journal, events: Frame[] = [], eventsAfterMs = 20) {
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
            value: { clientMessageId: 'op-1' }
          }
        : historyPage(accepted ? journal.after : journal.before, journal.submissions)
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
        await new Promise((resolve) => setTimeout(resolve, eventsAfterMs))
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

let output: MockInstance<typeof console.log>

beforeEach(() => {
  output = vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(() => vi.restoreAllMocks())

function printedResult(): Record<string, unknown> {
  const parsed: unknown = JSON.parse(output.mock.calls.map((call) => String(call[0])).join('\n'))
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

describe('chat send to a busy chat', () => {
  const EARLIER = turnRow('t-earlier', 'earlier')
  const STEER = {
    itemId: MESSAGE_KEY,
    body: { kind: 'message', role: 'user' },
    turnScope: { kind: 'turn', turnItemId: EARLIER.itemId }
  }
  const submission = (dispatchState: string, providerItemId: string | null = null) => [
    { clientMessageId: 'op-1', dispatchState, providerItemId }
  ]

  /** The message row as the handover writes it: scoped to the running turn, not yet answered. */
  function handedOver(): Journal {
    return { before: [EARLIER], after: [EARLIER, STEER], submissions: submission('pending') }
  }

  function changeAfter(ms: number, journal: Journal, change: Partial<Journal>) {
    setTimeout(() => Object.assign(journal, change), ms)
  }

  async function send(client: ReturnType<typeof host>, flags: Record<string, string | boolean>) {
    await Promise.all([
      CHAT_HANDLERS['chat send'](sendContext(client, flags)),
      vi.advanceTimersByTimeAsync(10_000)
    ])
    return printedResult()
  }

  const WAIT = { wait: true, timeout: '10000' }

  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('names no turn while the agent has not answered the message', async () => {
    expect(await send(host(handedOver()), {})).toMatchObject({
      clientMessageId: 'op-1',
      turnId: null
    })
  })

  it('names the turn the agent opened under its own id for the message', async () => {
    const client = host({
      before: [EARLIER],
      after: [EARLIER, STEER, turnRow('t-mine', 'claude:s:u-1')],
      submissions: submission('accepted', 'claude:s:u-1')
    })
    expect(await send(client, {})).toMatchObject({ turnId: 't-mine' })
  })

  it('--wait settles on the turn the agent ran the message as', async () => {
    const journal = handedOver()
    const client = host(journal, [finished('t-mine', 3)], 1000)
    changeAfter(500, journal, {
      after: [EARLIER, STEER, turnRow('t-mine', MESSAGE_KEY)],
      submissions: submission('accepted')
    })
    expect(await send(client, WAIT)).toMatchObject({ turnId: 't-mine', status: 'finished' })
  })

  it('--wait settles on the running turn when the agent folds the message in late', async () => {
    const journal = handedOver()
    const client = host(journal, [finished('t-earlier', 3)], 5000)
    changeAfter(4000, journal, { submissions: submission('accepted') })

    expect(await send(client, WAIT)).toMatchObject({ turnId: 't-earlier', status: 'finished' })
  })

  it('--wait passes over the earlier turn when the message opened its own late', async () => {
    const journal = handedOver()
    const client = host(journal, [finished('t-earlier', 3), finished('t-mine', 4)], 5000)
    changeAfter(4000, journal, {
      after: [EARLIER, STEER, turnRow('t-mine', MESSAGE_KEY)],
      submissions: submission('accepted')
    })
    expect(await send(client, WAIT)).toMatchObject({ turnId: 't-mine', status: 'finished' })
  })
})
