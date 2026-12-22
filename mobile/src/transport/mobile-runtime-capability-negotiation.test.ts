import { describe, expect, it, vi } from 'vitest'
import { rpcOk } from '../test-support/rpc-test-client'
import { negotiateMobileRuntimeCapabilities } from './mobile-runtime-capability-negotiation'
import { markRpcDeliveryUnknown } from './rpc-delivery-ambiguity'
import type { RpcResponse } from './types'
import { BROWSER_CLIENT_HOST_ROWS_CLIENT_CAPABILITY } from '../../../src/shared/browser-runtime-capabilities'

function negotiate(args: { reject: unknown; current?: boolean }): {
  onReady: ReturnType<typeof vi.fn>
  onFailure: ReturnType<typeof vi.fn>
} {
  const onReady = vi.fn()
  const onFailure = vi.fn()
  negotiateMobileRuntimeCapabilities({
    sendRequest: () => Promise.reject(args.reject),
    current: () => args.current ?? true,
    onReady,
    onFailure
  })
  return { onReady, onFailure }
}

describe('mobile runtime capability negotiation', () => {
  it.each([
    [
      'proceeds when the host never answers, so a slow link still reaches connected',
      markRpcDeliveryUnknown(new Error('Request timed out: runtime.clientCapabilities.update')),
      true
    ],
    [
      'proceeds when the socket drops the request mid-flight',
      markRpcDeliveryUnknown(new Error('Connection interrupted')),
      true
    ],
    [
      'fails a socket that could not put the advisory on the wire',
      new Error('Connection interrupted'),
      false
    ]
  ])('%s', async (_name, reject, proceeds) => {
    const { onReady, onFailure } = negotiate({ reject })

    await vi.waitFor(() => expect(proceeds ? onReady : onFailure).toHaveBeenCalledTimes(1))
    expect(proceeds ? onFailure : onReady).not.toHaveBeenCalled()
  })

  it('leaves a replaced session alone on an unanswered request', async () => {
    const timedOut = markRpcDeliveryUnknown(new Error('Request timed out'))
    const { onReady, onFailure } = negotiate({ reject: timedOut, current: false })

    await vi.waitFor(() => expect(onReady).not.toHaveBeenCalled())
    expect(onFailure).not.toHaveBeenCalled()
  })

  it('leaves a replaced session alone on a successful response', async () => {
    const onReady = vi.fn()
    const onFailure = vi.fn()
    negotiateMobileRuntimeCapabilities({
      sendRequest: () => Promise.resolve(rpcOk({})),
      current: () => false,
      onReady,
      onFailure
    })

    await vi.waitFor(() => expect(onReady).not.toHaveBeenCalled())
    expect(onFailure).not.toHaveBeenCalled()
  })

  it('advertises the latest page during authentication before publishing connected', async () => {
    let clientHostedRows = false
    const first = Promise.withResolvers<RpcResponse>()
    const second = Promise.withResolvers<RpcResponse>()
    const sendRequest = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
    const onReady = vi.fn()
    negotiateMobileRuntimeCapabilities({
      sendRequest,
      readClientHostedRows: () => clientHostedRows,
      current: () => true,
      onReady,
      onFailure: vi.fn()
    })
    clientHostedRows = true
    first.resolve(rpcOk({}))
    await vi.waitFor(() =>
      expect(sendRequest).toHaveBeenLastCalledWith('runtime.clientCapabilities.update', {
        clientCapabilities: expect.arrayContaining([BROWSER_CLIENT_HOST_ROWS_CLIENT_CAPABILITY])
      })
    )
    expect(onReady).not.toHaveBeenCalled()
    second.resolve(rpcOk({}))
    await vi.waitFor(() => expect(onReady).toHaveBeenCalledOnce())
  })
})
