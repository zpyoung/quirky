import { act } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { deferredPromise } from '../test-support/deferred-promise'
import { mountHookAsync, type MountedHook } from '../test-support/mounted-react'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcResponse } from '../transport/types'
import { markRpcDeliveryUnknown } from '../transport/rpc-delivery-ambiguity'
import { MOBILE_NATIVE_CHAT_SEND_TIMEOUT_MS } from './mobile-native-chat-send'
import { useMobileNativeChatStop } from './use-mobile-native-chat-stop'

// Why mocked: the reporter is tested on its own; here Stop's escapes must be counted alone.
const reportWorkerTerminalUserInput = vi.fn()
vi.mock('../terminal/worker-terminal-takeover-report', () => ({
  reportWorkerTerminalUserInput: (...args: unknown[]) => reportWorkerTerminalUserInput(...args)
}))

const ACCEPTED = rpcOk({ send: { accepted: true } })
const REFUSED = rpcOk({ send: { accepted: false } })
type Props = { enabled: boolean; streamIdentity: string }

describe('useMobileNativeChatStop', () => {
  let hook: MountedHook<Props, () => void>
  let client: ReturnType<typeof rpcTestClient>
  const onSendError = vi.fn()

  beforeEach(() => {
    vi.useFakeTimers()
    client = rpcTestClient([])
    client.sendRequest.mockResolvedValue(ACCEPTED)
    onSendError.mockReset()
    reportWorkerTerminalUserInput.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  async function render(): Promise<void> {
    hook = await mountHookAsync<Props, () => void>(
      ({ enabled, streamIdentity }) =>
        useMobileNativeChatStop({
          client,
          enabled,
          handleRef: { current: 'terminal-1' },
          deviceTokenRef: { current: 'mobile-1' },
          streamIdentity,
          cancelPending: vi.fn(),
          onSendError
        }),
      { enabled: true, streamIdentity: 'stream-1' }
    )
  }
  const stop = () => act(() => hook.current())
  const settleEscapes = () =>
    act(async () => {
      await Promise.resolve()
      await vi.runAllTimersAsync()
    })
  const pressStop = async () => {
    await render()
    stop()
    await settleEscapes()
  }
  const expectStopError = (message: string) => {
    expect(onSendError).toHaveBeenCalledOnce()
    expect(onSendError).toHaveBeenCalledWith(message)
  }

  it.each<[string, boolean, string]>([
    ['the acknowledged input lease is lost', false, 'stream-1'],
    ['the active stream changes', true, 'stream-2']
  ])('cancels the delayed second Escape when %s', async (_case, enabled, streamIdentity) => {
    await render()
    stop()
    expect(client.sendRequest).toHaveBeenCalledTimes(1)

    await hook.rerenderAsync({ enabled, streamIdentity })
    await settleEscapes()

    expect(client.sendRequest).toHaveBeenCalledTimes(1)
  })

  it('handles a rejected Escape without leaking an unhandled rejection', async () => {
    client.sendRequest.mockRejectedValue(new Error('disconnected'))
    await pressStop()

    expectStopError('Stop not sent')
  })

  it.each<[string, RpcResponse]>([
    ['RPC failure', rpcFail('stale', 'stale')],
    ['non-accepted send', REFUSED]
  ])('reports Stop not sent after a resolved %s', async (_case, response) => {
    client.sendRequest.mockResolvedValue(response)
    await pressStop()

    expectStopError('Stop not sent')
  })

  it.each([
    [
      'an ack lost after the frame was written',
      () => markRpcDeliveryUnknown(new Error('rpc timeout'))
    ],
    ['a logical client cutover', () => new Error('RPC interrupted by connection migration')]
  ])('reports Stop as unconfirmed after %s', async (_case, makeError) => {
    client.sendRequest.mockRejectedValue(makeError())
    await pressStop()

    // The Escape may have landed; a definite "not sent" invites a second Escape.
    expectStopError('Stop unconfirmed — check chat before retrying')
  })

  it.each([
    ['second', 0],
    ['first', 1]
  ])('stays quiet when the %s Escape fails after its sibling landed', async (_case, failIndex) => {
    let call = 0
    client.sendRequest.mockImplementation(() => {
      const index = call
      call += 1
      return index === failIndex
        ? Promise.reject(markRpcDeliveryUnknown(new Error('rpc timeout')))
        : Promise.resolve(ACCEPTED)
    })
    await pressStop()

    // Either Escape landing means the agent stopped, so the straggler must stay silent.
    expect(client.sendRequest).toHaveBeenCalledTimes(2)
    expect(onSendError).not.toHaveBeenCalled()
  })

  it('bounds the Escape on a reconnect wait instead of parking forever', async () => {
    await render()
    stop()

    // The budget covers the reconnect wait too, so a stop can't outlast its ceiling.
    expect(client.sendRequest).toHaveBeenCalledWith(
      'terminal.send',
      expect.anything(),
      expect.objectContaining({
        timeoutMs: MOBILE_NATIVE_CHAT_SEND_TIMEOUT_MS,
        budgetSpansConnect: true
      })
    )
  })

  it('suppresses an older Stop verdict after a newer Stop succeeds', async () => {
    const first = deferredPromise<RpcResponse>()
    client.sendRequest.mockReturnValueOnce(first.promise)
    await render()

    stop()
    stop()
    await settleEscapes()
    await act(async () => {
      first.reject(new Error('late failure'))
      await Promise.resolve()
    })

    expect(onSendError).not.toHaveBeenCalled()
  })

  it('reports the takeover once an Escape is accepted', async () => {
    await pressStop()

    expect(reportWorkerTerminalUserInput).toHaveBeenCalledWith(client, 'terminal-1')
  })

  it('does not report a Stop the host rejected', async () => {
    client.sendRequest.mockResolvedValue(REFUSED)
    await pressStop()

    expect(reportWorkerTerminalUserInput).not.toHaveBeenCalled()
  })
})
