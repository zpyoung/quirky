import { createElement } from 'react'
import type { ViewToken } from 'react-native'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentSessionReadPosition } from '../../../src/shared/agent-session-read-position'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import type { RpcClient } from '../transport/rpc-client'
import type { ConnectionState, RpcResponse } from '../transport/types'
import {
  useMobileNativeChatReadPosition,
  type MobileNativeChatReadPosition,
  type MobileNativeChatReadPositionSource
} from './use-mobile-native-chat-read-position'

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) }
}))
// the web page's own measuring; these tests drive the native list's viewability instead
vi.mock('./MobileNativeChatScrollHold', () => ({
  mobileNativeChatRowEndsOnScreen: () => ({ view: { top: 0, bottom: 0 }, ends: [] })
}))

const SESSION = 'session-1'
const reply = (id: string, sequence: number): NativeChatMessage => ({
  id,
  role: 'assistant',
  timestamp: null,
  source: 'transcript',
  blocks: [{ type: 'text', text: `answer ${id}` }],
  journalPosition: { sequence, index: 0 }
})
const rows: NativeChatMessage[] = [
  { id: 'u0', role: 'user', timestamp: null, source: 'transcript', blocks: [] },
  reply('x1', 1),
  reply('x2', 2)
]
const saved = (epoch: string): AgentSessionReadPosition => ({
  epoch,
  itemId: 'x1',
  position: { sequence: 1, index: 0 }
})

const ok = (result: unknown): RpcResponse => ({ id: 'r', ok: true, result })
const refused: RpcResponse = {
  id: 'r',
  ok: false,
  error: { code: 'runtime_error', message: 'session store unavailable' }
}

let stateListeners: ((state: ConnectionState) => void)[] = []
const sendRequest = vi.fn<RpcClient['sendRequest']>()
const client: RpcClient = {
  sendRequest,
  subscribe: vi.fn<RpcClient['subscribe']>(() => vi.fn()),
  updateTerminalSubscriptionViewport: () => {},
  getState: () => 'connected',
  getReconnectAttempt: () => 0,
  getLastConnectedAt: () => null,
  onStateChange: (listener) => {
    stateListeners.push(listener)
    return () => {
      stateListeners = stateListeners.filter((each) => each !== listener)
    }
  },
  notifyForeground: () => {},
  close: () => {}
}

let renderer: ReactTestRenderer | null = null
let hook: MobileNativeChatReadPosition | null = null
const listRef = { current: null }

function Harness({ source }: { source: MobileNativeChatReadPositionSource }): null {
  hook = useMobileNativeChatReadPosition({
    source,
    messages: rows,
    rows,
    rowKeyOf: (message) => message.id,
    hasMore: false,
    hidden: false,
    listRef
  })
  return null
}

const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)))
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))

async function open(epoch: string): Promise<void> {
  act(() => {
    renderer = create(createElement(Harness, { source: { client, sessionId: SESSION, epoch } }))
  })
  await settle()
}

/** The list at its end with every row on screen, so both replies' ends are in view. */
function showAll(): void {
  const viewableItems: ViewToken[] = rows.map((item, index) => ({
    item,
    key: item.id,
    index,
    isViewable: true
  }))
  act(() => hook?.onViewableItemsChanged({ viewableItems }))
}

const calls = (method: string) => sendRequest.mock.calls.filter(([name]) => name === method)
const markReads = () =>
  calls('agentSession.markRead').map(([, params]) =>
    params !== null && typeof params === 'object' && 'position' in params
      ? params.position
      : undefined
  )

beforeEach(() => {
  vi.useFakeTimers()
  sendRequest.mockReset()
  stateListeners = []
})

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
  hook = null
  vi.useRealTimers()
})

// before the fix a refusal read as "nothing saved", so the replies on screen were baselined as read
it('takes a refused opening read for no answer, and neither places a line nor writes', async () => {
  sendRequest.mockResolvedValue(refused)
  await open('e1')
  showAll()
  await wait(20_000)

  expect(hook?.unreadItemId).toBeNull()
  expect(calls('agentSession.markRead')).toEqual([])
})

// before the fix a failed opening read was never asked again for the visit
it('asks the host again on reconnect after a failed read, and only then writes', async () => {
  sendRequest.mockResolvedValueOnce(refused)
  await open('e1')
  showAll()

  sendRequest.mockImplementation(async (method) =>
    method === 'agentSession.readPosition'
      ? ok({ position: saved('e1'), firstUnreadReplyItemId: 'x2' })
      : ok({ position: { ...saved('e1'), itemId: 'x2', position: { sequence: 2, index: 0 } } })
  )
  act(() => stateListeners.forEach((listener) => listener('connected')))
  await settle()
  await wait(2_000)

  expect(calls('agentSession.readPosition')).toHaveLength(2)
  expect(markReads()).toEqual([{ epoch: 'e1', itemId: 'x2', position: { sequence: 2, index: 0 } }])
})

// before the fix a refused write read as settled, so the seen reply was never sent again
it('keeps a refused write and sends it again', async () => {
  let writes = 0
  sendRequest.mockImplementation(async (method, params) => {
    if (method === 'agentSession.readPosition') {
      return ok({ position: saved('e1'), firstUnreadReplyItemId: 'x2' })
    }
    writes += 1
    return writes === 1 ? refused : ok(params)
  })
  await open('e1')
  showAll()
  await wait(2_000)
  expect(markReads()).toHaveLength(1)

  await wait(15_000)
  expect(markReads()).toEqual([
    { epoch: 'e1', itemId: 'x2', position: { sequence: 2, index: 0 } },
    { epoch: 'e1', itemId: 'x2', position: { sequence: 2, index: 0 } }
  ])
})

// before the fix the old epoch's waiting write was flushed when the epoch changed
it('drops the waiting write when the journal epoch is replaced', async () => {
  sendRequest.mockImplementation(async (method, params) => {
    if (method === 'agentSession.readPosition') {
      return ok({ position: saved('e1'), firstUnreadReplyItemId: 'x2' })
    }
    return ok(params)
  })
  await open('e1')
  showAll()

  act(() => {
    renderer?.update(
      createElement(Harness, { source: { client, sessionId: SESSION, epoch: 'e2' } })
    )
  })
  await settle()
  await wait(20_000)

  expect(markReads()).not.toContainEqual(expect.objectContaining({ epoch: 'e1' }))
})
