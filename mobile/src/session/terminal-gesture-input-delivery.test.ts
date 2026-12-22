import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mountHook } from '../test-support/mounted-react'
import { deferredPromise } from '../test-support/deferred-promise'
import { useMobileSessionTerminalInput } from './use-mobile-session-terminal-input'
import { terminalInputSend } from '../terminal/mobile-terminal-operations'
import type { ConnectionState } from '../transport/types'

vi.mock('../terminal/mobile-terminal-operations', () => ({
  terminalInputSend: {
    request: vi.fn(),
    interpret: (response: { result: { send: { accepted: boolean } } }) =>
      response.result.send.accepted
  },
  terminalBufferClear: {}
}))
vi.mock('../terminal/worker-terminal-takeover-report', () => ({
  reportWorkerTerminalUserInput: vi.fn()
}))

const handle = 'term-gesture'
const up = '\x1b[A'
const down = '\x1b[B'
// A tap's press and release as the WebView reports it to an SGR-tracking TUI.
const click = '\x1b[<0;9;31M\x1b[<0;9;31m'
const ref = <T>(current: T) => ({ current })
const request = vi.mocked(terminalInputSend.request)
const accepted: Awaited<ReturnType<typeof terminalInputSend.request>> = {
  id: 'synthetic-rpc',
  ok: true,
  result: { send: { accepted: true } }
}

function fixture() {
  const client = {}
  const sendLiveInputClick = vi.fn(async () => true)
  const scope = {
    client,
    clientRef: ref<object | null>(client),
    connState: 'connected',
    connStateRef: ref<ConnectionState>('connected'),
    activeHandle: handle,
    activeHandleRef: ref<string | null>(handle),
    activeSessionTabTypeRef: ref<string | null>('terminal'),
    ptyModesRef: ref(new Map([[handle, { altScreen: true }]])),
    terminalGestureInputBucketsRef: ref(new Map()),
    terminalGestureInputQueuesRef: ref(new Map()),
    terminalGestureInputInFlightRef: ref(new Set()),
    deviceTokenRef: ref('synthetic-device'),
    sendLiveInputClick
  }
  const hook = mountHook(
    useMobileSessionTerminalInput,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this fixture supplies every field reached by the gesture and click paths; unrelated controller capabilities are not invoked.
    scope as unknown as Parameters<typeof useMobileSessionTerminalInput>[0]
  )
  return { actions: hook.current, scope, sendLiveInputClick }
}

function holdFirstRequest() {
  const pending = deferredPromise<typeof accepted>()
  request.mockReturnValueOnce(pending.promise)
  return () => pending.resolve(accepted)
}

async function settle() {
  await vi.advanceTimersByTimeAsync(0)
}

beforeEach(() => {
  vi.useFakeTimers()
  request.mockReset()
  request.mockResolvedValue(accepted)
})
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
})

it('sends the first scroll input without waiting for a timer', async () => {
  const { actions } = fixture()
  await actions.handleTerminalInput(handle, up)
  expect(request).toHaveBeenCalledTimes(1)
  expect(request).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ terminal: handle, text: up, enter: false }),
    expect.anything()
  )
})

it('keeps one request in flight and drains later movement in order after its acknowledgement', async () => {
  const release = holdFirstRequest()
  const { actions } = fixture()
  await actions.handleTerminalInput(handle, up)
  await actions.handleTerminalInput(handle, down)
  await actions.handleTerminalInput(handle, up)
  expect(request).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(16)
  expect(request).toHaveBeenCalledTimes(1)
  release()
  await settle()
  expect(request).toHaveBeenCalledTimes(2)
  expect(request.mock.calls.map((call) => call[1])).toEqual([
    expect.objectContaining({ text: up }),
    expect.objectContaining({ text: down + up })
  ])
})

it.each(['disconnected', 'inactive', 'expired'] as const)(
  'drops queued movement that becomes %s before the preceding request settles',
  async (reason) => {
    const release = holdFirstRequest()
    const { actions, scope } = fixture()
    await actions.handleTerminalInput(handle, up)
    await actions.handleTerminalInput(handle, down)
    if (reason === 'disconnected') {
      scope.connStateRef.current = 'reconnecting'
    }
    if (reason === 'inactive') {
      scope.activeHandleRef.current = 'another-terminal'
    }
    if (reason === 'expired') {
      await vi.advanceTimersByTimeAsync(251)
    }
    release()
    await settle()
    expect(request).toHaveBeenCalledTimes(1)
    expect(scope.terminalGestureInputQueuesRef.current.size).toBe(0)
  }
)

it('retains gesture validation and the per-sequence rate limit', async () => {
  const release = holdFirstRequest()
  const { actions } = fixture()
  await actions.handleTerminalInput(handle, 'plain text')
  await actions.handleTerminalInput('another-terminal', up)
  expect(request).not.toHaveBeenCalled()
  await actions.handleTerminalInput(handle, up.repeat(32))
  await actions.handleTerminalInput(handle, down.repeat(32))
  await actions.handleTerminalInput(handle, up)
  expect(request).toHaveBeenCalledTimes(1)
  release()
  await settle()
  expect(request).toHaveBeenCalledTimes(2)
  expect(request.mock.calls[1]?.[1]).toEqual(expect.objectContaining({ text: down.repeat(32) }))
})

it('sends a tap click through the live field queue even after a fling drained the bucket', async () => {
  const release = holdFirstRequest()
  const { actions, sendLiveInputClick } = fixture()
  await actions.handleTerminalInput(handle, up.repeat(32))
  await actions.handleTerminalInput(handle, down.repeat(32))
  await actions.handleTerminalInput(handle, click, { click: true })
  expect(sendLiveInputClick).toHaveBeenCalledWith(handle, click)
  release()
  await settle()
  await vi.advanceTimersByTimeAsync(16)
  expect(request.mock.calls.map((call) => call[1])).not.toContainEqual(
    expect.objectContaining({ text: expect.stringContaining('[<0;') })
  )
})

it('keeps the gesture validation in front of a click', async () => {
  const { actions, sendLiveInputClick } = fixture()
  await actions.handleTerminalInput(handle, 'plain text', { click: true })
  await actions.handleTerminalInput('another-terminal', click, { click: true })
  await vi.advanceTimersByTimeAsync(16)
  expect(sendLiveInputClick).not.toHaveBeenCalled()
  expect(request).not.toHaveBeenCalled()
})
