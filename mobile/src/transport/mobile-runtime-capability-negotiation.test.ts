import { describe, expect, it, vi } from 'vitest'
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
  it('proceeds when the host never answers, so a slow link still reaches connected', async () => {
    const timedOut = markRpcDeliveryUnknown(
      new Error('Request timed out: runtime.clientCapabilities.update')
    )
    const { onReady, onFailure } = negotiate({ reject: timedOut })

    await vi.waitFor(() => expect(onReady).toHaveBeenCalledTimes(1))
    expect(onFailure).not.toHaveBeenCalled()
  })

  it('proceeds when the socket drops the request mid-flight', async () => {
    const interrupted = markRpcDeliveryUnknown(new Error('Connection interrupted'))
    const { onReady, onFailure } = negotiate({ reject: interrupted })

    await vi.waitFor(() => expect(onReady).toHaveBeenCalledTimes(1))
    expect(onFailure).not.toHaveBeenCalled()
  })

  it('fails a socket that could not put the advisory on the wire', async () => {
    const { onReady, onFailure } = negotiate({ reject: new Error('Connection interrupted') })

    await vi.waitFor(() => expect(onFailure).toHaveBeenCalledTimes(1))
    expect(onReady).not.toHaveBeenCalled()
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
      sendRequest: () =>
        Promise.resolve({ id: 'capability-1', ok: true, result: {} } as RpcResponse),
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
    first.resolve({ id: 'first', ok: true, result: {} })
    await vi.waitFor(() =>
      expect(sendRequest).toHaveBeenLastCalledWith('runtime.clientCapabilities.update', {
        clientCapabilities: expect.arrayContaining([BROWSER_CLIENT_HOST_ROWS_CLIENT_CAPABILITY])
      })
    )
    expect(onReady).not.toHaveBeenCalled()
    second.resolve({ id: 'second', ok: true, result: {} })
    await vi.waitFor(() => expect(onReady).toHaveBeenCalledOnce())
  })
})
