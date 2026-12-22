import { describe, expect, it, vi } from 'vitest'
import { mountHook } from '../test-support/mounted-react'
import { rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import { markRpcDeliveryUnknown } from '../transport/rpc-delivery-ambiguity'
import { useMobileNativeChatCancelAsk } from './use-mobile-native-chat-cancel-ask'

function fixture() {
  const client = rpcTestClient(() => rpcOk({ send: { accepted: true } }))
  const cancelPending = vi.fn()
  const onSendError = vi.fn()
  const hook = mountHook<void, () => Promise<boolean>>(
    () =>
      useMobileNativeChatCancelAsk({
        client,
        enabled: true,
        handleRef: { current: 'terminal' },
        deviceTokenRef: { current: 'device' },
        cancelPending,
        onSendError
      }),
    undefined
  )
  return {
    sendRequest: client.sendRequest,
    cancelPending,
    onSendError,
    cancel: () => hook.current()
  }
}

describe('mobile question rejection', () => {
  it('cancels pending answer writes then sends exactly one Escape without submitting', async () => {
    const f = fixture()
    await expect(f.cancel()).resolves.toBe(true)
    expect(f.cancelPending).toHaveBeenCalledOnce()
    const sends = f.sendRequest.mock.calls.filter(([method]) => method === 'terminal.send')
    expect(sends).toHaveLength(1)
    expect(sends[0]?.[1]).toMatchObject({ terminal: 'terminal', text: '\x1b', enter: false })
    expect(f.onSendError).not.toHaveBeenCalled()
  })

  it('reports ambiguous rejection delivery without retrying into a changed selector', async () => {
    const f = fixture()
    f.sendRequest.mockRejectedValue(markRpcDeliveryUnknown(new Error('connection lost')))
    await expect(f.cancel()).resolves.toBe(false)
    expect(f.sendRequest).toHaveBeenCalledOnce()
    expect(f.onSendError).toHaveBeenCalledWith('Cancel unconfirmed — check chat before retrying')
  })
})
