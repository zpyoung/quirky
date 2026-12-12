import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HandlerContext } from '../dispatch'
import { AGENT_SESSION_HANDLERS } from './agent-session-commands'
import { CHAT_HANDLERS } from './chat'

const SESSION = 'claude_0b1c2d3e_4f5a_4b6c_8d7e_9f0a1b2c3d4e'
const OTHER_SESSION = 'codex_11112222_3333_4444_5555_666677778888'
const EPOCH = 'epoch-1'

type Handlers = Record<string, (params: Record<string, unknown>) => unknown>
type StreamFn = (
  method: string,
  params: unknown,
  onFrame: (frame: unknown) => void,
  options?: { signal?: AbortSignal }
) => Promise<void>

function untilAborted(signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    if (!signal || signal.aborted) {
      resolve()
      return
    }
    signal.addEventListener('abort', () => resolve(), { once: true })
  })
}

function fakeClient(options: { remote?: boolean; handlers?: Handlers; stream?: StreamFn } = {}) {
  const handlers: Handlers = {
    'agentSession.history': () => ({
      ok: true,
      page: { epoch: EPOCH, fence: 7, items: [], hasOlder: false, window: {} }
    }),
    ...options.handlers
  }
  const call = vi.fn(async (method: string, params?: unknown, _options?: unknown) => {
    const handler = handlers[method]
    if (!handler) {
      throw new Error(`unexpected call to ${method}`)
    }
    const record = typeof params === 'object' && params !== null ? { ...params } : {}
    return { id: 'req-1', ok: true as const, result: handler(record), _meta: { runtimeId: 'rt-1' } }
  })
  const stream = vi.fn<StreamFn>(options.stream ?? (async () => {}))
  return { isRemote: options.remote ?? false, call, stream }
}

function context(
  client: ReturnType<typeof fakeClient>,
  flags: Record<string, string | boolean>,
  json = true
): HandlerContext {
  // SAFETY: the handlers read only flags, cwd, json and the client calls this fake implements
  return {
    flags: new Map(Object.entries(flags)),
    client,
    cwd: '/',
    json
  } as unknown as HandlerContext
}

let output: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  output = vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(() => vi.restoreAllMocks())

function printedResult(): Record<string, unknown> {
  const text = output.mock.calls.map((call: unknown[]) => String(call[0])).join('\n')
  const parsed: unknown = JSON.parse(text)
  const result =
    typeof parsed === 'object' && parsed !== null && 'result' in parsed ? parsed.result : null
  if (typeof result !== 'object' || result === null) {
    throw new Error(`no result printed: ${text}`)
  }
  return { ...result }
}

function printedText(): string {
  return output.mock.calls.map((call: unknown[]) => String(call[0])).join('\n')
}

describe('chat list', () => {
  const SNAPSHOT = {
    type: 'snapshot',
    sessions: [
      {
        sessionId: SESSION,
        workspaceId: 'wt-1',
        agent: 'claude',
        status: 'working',
        model: 'opus',
        conversationName: 'Fix flaky test'
      },
      { sessionId: OTHER_SESSION, workspaceId: 'wt-2', agent: 'codex', status: null }
    ]
  }

  function listingClient() {
    return fakeClient({
      stream: async (_method, _params, onFrame, options) => {
        onFrame({ type: 'ready' })
        onFrame(SNAPSHOT)
        onFrame({ type: 'status', session: SNAPSHOT.sessions[0] })
        await untilAborted(options?.signal)
      }
    })
  }

  it('prints the sessions from the first snapshot frame and closes the stream', async () => {
    const client = listingClient()
    await CHAT_HANDLERS['chat list'](context(client, {}))

    expect(client.stream).toHaveBeenCalledTimes(1)
    const [method, , , options] = client.stream.mock.calls[0]
    expect(method).toBe('agentSession.subscribeStatus')
    expect(options?.signal?.aborted).toBe(true)
    expect(options).toMatchObject({ publicContract: true })
    expect(printedResult().sessions).toEqual([
      {
        sessionId: SESSION,
        agent: 'claude',
        status: 'working',
        workspace: 'wt-1',
        model: 'opus',
        name: 'Fix flaky test'
      },
      {
        sessionId: OTHER_SESSION,
        agent: 'codex',
        status: null,
        workspace: 'wt-2',
        model: null,
        name: null
      }
    ])
  })

  it('narrows to one workspace', async () => {
    const client = listingClient()
    await CHAT_HANDLERS['chat list'](context(client, { workspace: 'id:wt-2' }))
    expect(printedResult().sessions).toEqual([
      expect.objectContaining({ sessionId: OTHER_SESSION })
    ])
  })

  it('prints a table in text mode', async () => {
    await CHAT_HANDLERS['chat list'](context(listingClient(), {}, false))
    const lines = printedText().split('\n')
    expect(lines).toHaveLength(2)
    expect(lines[0]).toMatch(new RegExp(`^${SESSION}\\s+claude\\s+working\\s+wt-1\\s+opus$`))
    expect(lines[1]).toMatch(new RegExp(`^${OTHER_SESSION}\\s+codex\\s+-\\s+wt-2\\s+-$`))
  })

  it('fails as unavailable when the stream ends without a snapshot', async () => {
    const client = fakeClient({ stream: async () => {} })
    await expect(CHAT_HANDLERS['chat list'](context(client, {}))).rejects.toMatchObject({
      code: 'unavailable'
    })
  })

  it('reads past the naming-only snapshot the host sends before the full one', async () => {
    const client = fakeClient({
      stream: async (_method, _params, onFrame, options) => {
        onFrame({ type: 'snapshot', sessions: [], namingActiveSessionIds: [SESSION] })
        onFrame(SNAPSHOT)
        await untilAborted(options?.signal)
      }
    })
    await CHAT_HANDLERS['chat list'](context(client, {}))
    expect(printedResult().sessions).toMatchObject([
      { sessionId: SESSION },
      { sessionId: OTHER_SESSION }
    ])
  })

  it('fails as unavailable, not empty, when only the naming snapshot arrives', async () => {
    const client = fakeClient({
      stream: async (_method, _params, onFrame) => {
        onFrame({ type: 'snapshot', sessions: [], namingActiveSessionIds: [] })
      }
    })
    await expect(CHAT_HANDLERS['chat list'](context(client, {}))).rejects.toMatchObject({
      code: 'unavailable'
    })
  })

  it('shows a live session after the naming-only snapshot, like list', async () => {
    const client = fakeClient({
      stream: async (_method, _params, onFrame, options) => {
        onFrame({ type: 'snapshot', sessions: [], namingActiveSessionIds: [SESSION] })
        onFrame(SNAPSHOT)
        await untilAborted(options?.signal)
      }
    })
    await AGENT_SESSION_HANDLERS['agent show'](context(client, { id: SESSION }))
    expect(printedResult()).toMatchObject({ sessionId: SESSION, agent: 'claude' })
  })
})
